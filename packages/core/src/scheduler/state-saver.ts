import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { LeaseRequest, StateStore, StoredTask } from '../store/store.ts';
import { toStoredState } from '../store/stored-task.ts';
import { boundsKey, triggerKey } from '../task/trigger-key.ts';
import type { Timer } from '../time/clock.ts';
import type { SchedulerContext } from './context.ts';

/** The first retry of a failed save waits this long, doubling up to SAVE_RETRY_MAX_MS. */
export const SAVE_RETRY_MS = 1_000;
export const SAVE_RETRY_MAX_MS = 30_000;
/** Tries of the final save at `stop()`, back to back. */
export const FINAL_SAVE_TRIES = 3;

/**
 * Saves task state to a state store, moments after it changes. A `touch()` schedules one flush; a flush
 * saves the tasks whose stored form differs from what was last saved, plus removed ones, in one
 * `saveTasks` call. Diffing means a missed `touch()` is caught by the next flush or the final save.
 * One save is in flight at a time. A failed save is reported (once per distinct error) and retried on
 * a timer, so a quiet scheduler still gets its state saved.
 */
export class StateSaver {
    readonly #ctx: SchedulerContext;
    readonly #store: StateStore;
    readonly #request: () => LeaseRequest;
    readonly #onLocked: (error: unknown) => void;
    /** Each task's stored JSON as last saved (or loaded). */
    readonly #saved = new Map<string, string>();
    readonly #removed = new Set<string>();
    /** Entries written by a newer version: never overwritten. */
    readonly #frozen = new Set<string>();
    readonly #writes = new Set<Promise<unknown>>();
    #active = false;
    #scheduled = false;
    #inFlight: Promise<boolean> | undefined;
    /** A flush queued behind the one in flight; later calls share it. */
    #next: Promise<boolean> | undefined;
    #retryTimer: Timer | undefined;
    #retryMs = SAVE_RETRY_MS;
    #lastError: string | undefined;

    constructor(ctx: SchedulerContext, store: StateStore, request: () => LeaseRequest, onLocked: (error: unknown) => void) {
        this.#ctx = ctx;
        this.#store = store;
        this.#request = request;
        this.#onLocked = onLocked;
    }

    /** Saving starts once the lease is held. */
    activate(): void {
        this.#active = true;
    }

    /** No more saves: after release, fencing or a crash. Cancels a waiting retry. */
    deactivate(): void {
        this.#active = false;
        this.#retryTimer?.cancel();
        this.#retryTimer = undefined;
    }

    /** What the store holds for a task, as restored, so an unchanged task isn't saved again. */
    loaded(name: string, state: unknown): void {
        this.#saved.set(name, JSON.stringify(state));
    }

    /** Never save this task in this process: its entry was written by a newer version. */
    freeze(name: string): void {
        this.#frozen.add(name);
    }

    /** A removed task: its entry is deleted in the next save, and a task added later under the name starts fresh. */
    removed(name: string): void {
        this.#saved.delete(name);
        this.#frozen.delete(name);
        this.#removed.add(name);
    }

    /** A history write in progress; `stop()` waits for it before the final save. */
    track(write: Promise<unknown>): void {
        if (!this.#active) return;
        const settled: Promise<unknown> = write.then(
            () => this.#writes.delete(settled),
            () => this.#writes.delete(settled)
        );
        this.#writes.add(settled);
    }

    /** Task state changed: flush once the current synchronous work is done. */
    touch(): void {
        if (!this.#active || this.#scheduled) return;
        this.#scheduled = true;
        queueMicrotask(() => {
            this.#scheduled = false;
            void this.flush();
        });
    }

    /** Saves what changed. Resolves true if the store now holds the current state. Never rejects. */
    flush(): Promise<boolean> {
        if (!this.#active) return Promise.resolve(false);
        if (this.#next !== undefined) return this.#next;
        if (this.#inFlight !== undefined) {
            this.#next = this.#inFlight.then(() => {
                this.#next = undefined;
                return this.flush();
            });
            return this.#next;
        }
        this.#inFlight = this.#save().finally(() => {
            this.#inFlight = undefined;
        });
        return this.#inFlight;
    }

    /** `stop()`: waits for history writes, then saves, trying up to FINAL_SAVE_TRIES times. */
    async finalSave(): Promise<void> {
        await Promise.allSettled([...this.#writes]);
        for (let tries = 0; tries < FINAL_SAVE_TRIES && this.#active; tries++) {
            if (await this.flush()) return;
        }
    }

    async #save(): Promise<boolean> {
        const put: StoredTask[] = [];
        const texts = new Map<string, string>();
        for (const runtime of this.#ctx.registry.all()) {
            const { name, trigger } = runtime.task;
            if (this.#frozen.has(name)) continue;
            const text = JSON.stringify(toStoredState(runtime.state, triggerKey(trigger), boundsKey(trigger)));
            if (this.#saved.get(name) !== text) {
                put.push({ name, state: JSON.parse(text) as unknown });
                texts.set(name, text);
            }
        }
        const remove = [...this.#removed].filter(name => this.#ctx.registry.get(name) === undefined);
        if (put.length === 0 && remove.length === 0) {
            this.#removed.clear();
            return true;
        }
        try {
            await this.#store.saveTasks(this.#request(), put, remove);
        } catch (error) {
            this.#failed(error);
            return false;
        }
        for (const [name, text] of texts) this.#saved.set(name, text);
        for (const name of remove) this.#removed.delete(name);
        this.#succeeded();
        return true;
    }

    #failed(error: unknown): void {
        if ((error as { code?: unknown } | null)?.code === ErrorCode.STORE_LOCKED) {
            this.deactivate();
            this.#onLocked(error);
            return;
        }
        const key = error instanceof Error ? error.message : String(error);
        if (key !== this.#lastError) {
            this.#lastError = key;
            this.#ctx.reportError(
                new TaskSchedulerError(ErrorCode.INTERNAL, 'the store failed to save task state; retrying', { cause: error })
            );
        }
        if (this.#active && this.#retryTimer === undefined) {
            const { clock } = this.#ctx.options;
            this.#retryTimer = clock.setTimer(
                clock.now() + this.#retryMs,
                () => {
                    this.#retryTimer = undefined;
                    void this.flush();
                },
                { unref: true }
            );
            this.#retryMs = Math.min(this.#retryMs * 2, SAVE_RETRY_MAX_MS);
        }
    }

    #succeeded(): void {
        if (this.#lastError !== undefined) {
            this.#ctx.log('info', 'saving task state works again');
            this.#lastError = undefined;
        }
        this.#retryMs = SAVE_RETRY_MS;
        this.#retryTimer?.cancel();
        this.#retryTimer = undefined;
    }
}
