import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { StateStore } from '../store/store.ts';
import type { PersistHooks, SchedulerContext } from './context.ts';
import { LeaseKeeper } from './lease-keeper.ts';
import { restoreTask } from './restore.ts';
import { settlesWithin, STORE_ANSWER_MS } from './settles-within.ts';
import { ago } from './start-report.ts';
import type { TaskRuntime } from './runtime.ts';
import { StateSaver } from './state-saver.ts';

/** What `start()` learned from the store, for its summary line. */
export interface RestoreSummary {
    readonly location: string;
    readonly lastSavedAt?: number;
    readonly restored: number;
    /** Stored entries whose tasks aren't added. They stay in the store. */
    readonly unknown: readonly string[];
}

/**
 * Task state across restarts, for a scheduler whose store is a state store: claims the store at
 * `start()`, restores each task's stored entry, saves changes as they happen, keeps the lease, and
 * at `stop()` saves one last time and gives the lease back. Losing the lease fences the scheduler:
 * it reports STORE_LOCKED, saves nothing more, and `onFence` stops it at once.
 */
export class Persistence {
    readonly hooks: PersistHooks;
    readonly #ctx: SchedulerContext;
    readonly #lease: LeaseKeeper;
    readonly #saver: StateSaver;
    readonly #onFence: () => void;
    /** Stored entries by task name, as claimed; a task added later in this process still finds its own. */
    readonly #entries = new Map<string, unknown>();
    #location = 'the store';
    #claiming: Promise<unknown> | undefined;
    #done = false;

    constructor(ctx: SchedulerContext, store: StateStore, claimTimeoutMs: number, onFence: () => void) {
        this.#ctx = ctx;
        this.#onFence = onFence;
        this.#lease = new LeaseKeeper(ctx, store, claimTimeoutMs, cause => this.#fence(cause));
        this.#saver = new StateSaver(ctx, store, () => this.#lease.request(), cause => this.#fence(cause));
        this.hooks = {
            enabled: true,
            touch: () => this.#saver.touch(),
            track: write => this.#saver.track(write),
            // Later, since this is called in the middle of settling a run, and fencing stops the scheduler.
            lost: cause => queueMicrotask(() => this.#fence(cause)),
            whenFresh: body => this.#lease.whenFresh(body),
            removed: name => {
                // Before the store is claimed, a removed task was never this scheduler's to forget: its entry stays.
                if (!this.#saver.active) return;
                this.#entries.delete(name);
                this.#saver.removed(name);
                this.#saver.touch();
            }
        };
    }

    /** Claims the store (waiting while another scheduler holds it) and restores every task added so far. */
    async claim(): Promise<RestoreSummary> {
        this.#done = false; // a start that failed may be tried again
        const claiming = this.#lease.claim();
        this.#claiming = claiming.catch(() => {});
        const claim = await claiming;
        this.#location = claim.location ?? 'the store';
        const previous = claim.tookOverFrom;
        if (previous !== undefined) {
            const now = this.#ctx.options.clock.now();
            this.#ctx.log(
                'warn',
                `took over ${this.#location} from ${previous.owner}, which never gave it back (it crashed or was killed); ` +
                    `its lease was last renewed ${ago(now, previous.renewedAt)} ago`
            );
        }
        for (const task of claim.tasks) this.#entries.set(task.name, task.state);
        this.#saver.activate();
        let restored = 0;
        for (const runtime of this.#ctx.registry.all()) {
            if (this.restore(runtime)) restored++;
        }
        const unknown = [...this.#entries.keys()].filter(name => this.#ctx.registry.get(name) === undefined);
        return {
            location: this.#location,
            restored,
            unknown,
            ...(claim.lastSavedAt === undefined ? {} : { lastSavedAt: claim.lastSavedAt })
        };
    }

    /** Applies the task's stored entry, if there is one. True if state was restored. */
    restore(runtime: TaskRuntime): boolean {
        const stored = this.#entries.get(runtime.task.name);
        if (stored === undefined || !restoreTask(this.#ctx, this.#saver, runtime, stored)) return false;
        const { paused } = runtime.state;
        if (paused !== undefined) {
            const name = runtime.task.name;
            this.#ctx.log(
                'warn',
                `has been paused since ${new Date(paused.at).toISOString()} (${paused.reason}); call ` +
                    `scheduler.resume("${name}") to run it again, or reset its stored state`,
                name
            );
        }
        return true;
    }

    /** The scheduler is running: keep the lease. */
    started(): void {
        this.#lease.startRenewing();
    }

    /**
     * The end of `stop()`. After a run (`save`), waits for history writes, saves one last time and gives
     * the lease back. Stopped while starting, it stops claiming, or gives back a lease without saving.
     * Does nothing after fencing. A store that doesn't answer is waited for only so long: `saveLimitMs` for the
     * save, STORE_ANSWER_MS for the rest. A claim that still arrives later is given back.
     */
    async stop(save: boolean, saveLimitMs = STORE_ANSWER_MS): Promise<void> {
        if (this.#done) return;
        this.#lease.cancelClaim();
        if (this.#claiming !== undefined) await settlesWithin(this.#ctx.options.clock, STORE_ANSWER_MS, this.#claiming);
        if (save && this.#lease.held) await this.#saver.finalSave(saveLimitMs);
        if (this.#done) return;
        this.#done = true;
        this.#saver.deactivate();
        await this.#lease.release();
    }

    /** A simulated crash: everything stops, nothing is saved or released. */
    crash(): void {
        this.#done = true;
        this.#saver.deactivate();
        this.#lease.drop();
    }

    #fence(cause: unknown): void {
        if (this.#done) return;
        this.#done = true;
        this.#saver.deactivate();
        this.#lease.drop();
        this.#ctx.reportError(
            new TaskSchedulerError(ErrorCode.STORE_LOCKED, `lost the store at ${this.#location}; stopping`, { cause })
        );
        this.#onFence();
    }
}
