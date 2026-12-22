import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import { isLocked } from '../store/lease.ts';
import type { LeaseRequest, StateStore, StoredTask } from '../store/store.ts';
import type { StoredTaskState } from '../store/stored-task-read.ts';
import { NOTHING_KEPT, toStoredState, type KeptFields } from '../store/stored-task.ts';
import { currentKeys } from '../task/trigger-key/index.ts';
import type { NormalizedTask } from '../task/types.ts';
import type { Timer } from '../time/clock.ts';
import type { SchedulerContext } from './context.ts';
import { noAnswer, settlesWithin, STORE_ANSWER_MS } from './settles-within.ts';

/** The first retry of a failed save waits this long, doubling up to SAVE_RETRY_MAX_MS. */
export const SAVE_RETRY_MS = 1_000;
export const SAVE_RETRY_MAX_MS = 30_000;
/** Tries of the final save at `stop()`, and the pause between them. */
export const FINAL_SAVE_TRIES = 3;
export const FINAL_SAVE_PAUSE_MS = 100;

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
    /** What a restored entry holds that this version can't use, and the trigger key it was restored for. */
    readonly #kept = new Map<string, { readonly fields: KeptFields; readonly trigger: string }>();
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
    /** What the last failed save failed with. */
    #failure: unknown;
    /** Until when the store is known to hold everything, epoch ms. */
    #savedAt = 0;

    constructor(ctx: SchedulerContext, store: StateStore, request: () => LeaseRequest, onLocked: (error: unknown) => void) {
        this.#ctx = ctx;
        this.#store = store;
        this.#request = request;
        this.#onLocked = onLocked;
    }

    get active(): boolean {
        return this.#active;
    }

    /** Saving starts once the lease is held. */
    activate(): void {
        this.#active = true;
        this.#savedAt = this.#ctx.options.clock.now();
    }

    /** No more saves: after release, fencing or a crash. Cancels a waiting retry. */
    deactivate(): void {
        this.#active = false;
        this.#retryTimer?.cancel();
        this.#retryTimer = undefined;
    }

    /**
     * What the store holds for a task, as restored. An unchanged task isn't saved again, and fields this version
     * can't use are saved back with it, except unknown ones after its trigger changed.
     */
    loaded(task: NormalizedTask, entry: StoredTaskState, triggerChanged: boolean): void {
        const { name } = task;
        const { keys, state, kept, scheduleLost } = entry;
        // Compared with what the next save would write. The stored text itself may order its fields differently.
        if (!scheduleLost) this.#saved.set(name, JSON.stringify(toStoredState(state, keys, kept)));
        const fields = triggerChanged ? { ...kept, unknown: {} } : kept;
        this.#kept.set(name, { fields, trigger: currentKeys(task.trigger).trigger });
    }

    /** Never save this task in this process: its entry was written by a newer version. */
    freeze(name: string): void {
        this.#frozen.add(name);
    }

    /** A removed task: its entry is deleted in the next save, and a task added later under the name starts fresh. */
    removed(name: string): void {
        this.#saved.delete(name);
        this.#kept.delete(name);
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

    /**
     * `stop()`: waits for history writes, then saves, trying up to FINAL_SAVE_TRIES times. Each of the two steps takes
     * at most `limitMs`, so a store that hangs can't hang `stop()`. What couldn't be written is reported.
     */
    async finalSave(limitMs: number): Promise<void> {
        const { clock } = this.#ctx.options;
        const until = clock.now() + limitMs;
        const report = (message: string, cause: unknown) =>
            this.#ctx.reportError(new TaskSchedulerError(ErrorCode.INTERNAL, message, { cause }));
        if (this.#writes.size > 0 && !(await settlesWithin(clock, limitMs, Promise.allSettled([...this.#writes])))) {
            report('the last runs may be missing from the history', noAnswer(limitMs));
        }
        const left = Math.min(limitMs, Math.max(until - clock.now(), STORE_ANSWER_MS));
        const saving = this.#saveBeforeStop();
        const answered = await settlesWithin(clock, left, saving);
        // Not active any more: the lease was lost meanwhile, which is reported already.
        if (!this.#active || (answered && (await saving))) return;
        const since = new Date(this.#savedAt).toISOString();
        report(`the final save failed; changes since ${since} are lost`, answered ? this.#failure : noAnswer(left));
    }

    async #saveBeforeStop(): Promise<boolean> {
        const { clock } = this.#ctx.options;
        for (let tries = 1; this.#active; tries++) {
            if (await this.flush()) return true;
            if (tries === FINAL_SAVE_TRIES) return false;
            await new Promise<void>(resolve => void clock.setTimer(clock.now() + FINAL_SAVE_PAUSE_MS, resolve, { elapsed: true }));
        }
        return false;
    }

    async #save(): Promise<boolean> {
        const put: StoredTask[] = [];
        const texts = new Map<string, string>();
        for (const runtime of this.#ctx.registry.all()) {
            const { name, trigger } = runtime.task;
            if (this.#frozen.has(name)) continue;
            const keys = currentKeys(trigger);
            const text = JSON.stringify(toStoredState(runtime.state, keys, this.#keptFor(name, keys.trigger)));
            if (this.#saved.get(name) !== text) {
                put.push({ name, state: JSON.parse(text) as unknown });
                texts.set(name, text);
            }
        }
        const remove = [...this.#removed].filter(name => this.#ctx.registry.get(name) === undefined);
        if (put.length === 0 && remove.length === 0) {
            this.#removed.clear();
            this.#savedAt = this.#ctx.options.clock.now();
            return true;
        }
        const request = this.#request();
        try {
            await this.#store.saveTasks(request, put, remove);
        } catch (error) {
            this.#failed(error);
            return false;
        }
        for (const [name, text] of texts) this.#saved.set(name, text);
        for (const name of remove) this.#removed.delete(name);
        this.#savedAt = request.now;
        this.#succeeded();
        return true;
    }

    #keptFor(name: string, trigger: string): KeptFields {
        const kept = this.#kept.get(name);
        if (kept === undefined) return NOTHING_KEPT;
        if (kept.trigger === trigger) return kept.fields;
        // `update()` changed the trigger: unknown fields may describe the old schedule.
        const fields = { ...kept.fields, unknown: {} };
        this.#kept.set(name, { fields, trigger });
        return fields;
    }

    #failed(error: unknown): void {
        if (isLocked(error)) {
            this.deactivate();
            this.#onLocked(error);
            return;
        }
        this.#failure = error;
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
