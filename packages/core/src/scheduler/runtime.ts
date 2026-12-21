import type { ChainLink } from '../run/chain.ts';
import type { FinishedRun } from '../run/run-task.ts';
import type { RunRecord, RunTrigger } from '../run/types.ts';
import type { TaskSnapshot, TaskStatus } from '../task/snapshot.ts';
import { initialTaskState, type TaskState } from '../task/task-state.ts';
import type { NormalizedTask } from '../task/types.ts';
import type { Timer } from '../time/clock.ts';

/** A run that was asked for but hasn't started: a due schedule, a parent's success, a manual trigger, a retry. */
export interface PendingRun {
    readonly trigger: RunTrigger;
    /** When it was due, epoch ms. */
    readonly scheduledFor: number;
    readonly parents: readonly ChainLink[];
    /** `ctx.input`, worked out when the run was asked for, so a later change to the task can't mismatch it. */
    readonly input: unknown;
    /** `ctx.args` for this run only. Absent: the task's `args` as of when the attempt starts. */
    readonly args?: { readonly value: unknown };
    readonly attempt: number;
    /**
     * The occurrence this run makes good, epoch ms: when it was due. Set on schedule runs (and catch-up runs); a retry
     * keeps it while its own `scheduledFor` moves. Startup, manual and dependency runs have none.
     */
    readonly occurrence?: number;
    /** A catch-up run that makes up an occurrence `times` hasn't counted yet (a missed one, not one cut short). */
    readonly countsTowardTimes?: boolean;
    /** For a retry: the attempt that failed. It becomes the sequence's result if the retry is dropped before it starts. */
    readonly previous?: FinishedRun;
    /** Called once when the run sequence ends: with the final attempt's record, or null if it never started. */
    readonly settled?: (record: RunRecord | null) => void;
}

/** A retry: the next attempt of a sequence, carrying the attempt that failed. */
export type RetryRun = PendingRun & { readonly previous: FinishedRun };

export const isRetry = (run: PendingRun): run is RetryRun => run.previous !== undefined;

/** A failed attempt waiting to be tried again. */
export interface PendingRetry {
    readonly timer: Timer;
    readonly next: RetryRun;
}

/** The scheduler's bookkeeping for one task. Never handed out; `snapshot()` is the public view. */
export interface TaskRuntime {
    /** The current definition. Replaced only through `TaskRegistry.replace`, which keeps the graph in step. */
    task: NormalizedTask;
    /** The durable part, which a persistent store will save. */
    readonly state: TaskState;
    disabled: boolean;
    /** The schedule has no more runs. */
    done: boolean;
    removed: boolean;
    /** When the pending schedule timer fires. */
    nextRunAt?: number;
    timer?: Timer;
    /** Start times of recent attempts, for the runaway guard. */
    recentStarts: number[];
    /** Attempts in progress. */
    active: number;
    /** Runs waiting for a free slot (`maxConcurrent`). */
    waiting: number;
    readonly retries: Set<PendingRetry>;
    /** Runs waiting for the current one to finish (`overlap: 'queue'`). */
    readonly queue: PendingRun[];
    /** Fan-in: the latest successful run of each parent since this task last ran. */
    readonly joins: Map<string, ChainLink>;
    /** Open occurrences: how many run requests are open per occurrence time. `state.openSince` is the earliest. */
    readonly open: Map<number, number>;
}

export function createRuntime(task: NormalizedTask): TaskRuntime {
    return {
        task,
        state: initialTaskState(),
        disabled: false,
        done: false,
        removed: false,
        recentStarts: [],
        active: 0,
        waiting: 0,
        retries: new Set(),
        queue: [],
        joins: new Map(),
        open: new Map()
    };
}

/** Running, waiting to retry, or waiting for a slot: a new run would overlap. */
export function isBusy(runtime: TaskRuntime): boolean {
    return runtime.active > 0 || runtime.waiting > 0 || runtime.retries.size > 0;
}

export function statusOf(runtime: TaskRuntime): TaskStatus {
    if (runtime.disabled) return 'disabled';
    if (runtime.state.paused !== undefined) return 'paused';
    if (runtime.active > 0) return 'running';
    if (runtime.retries.size > 0) return 'retrying';
    if (runtime.waiting > 0) return 'queued';
    if (runtime.done) return 'done';
    return 'idle';
}

export function snapshot(runtime: TaskRuntime): TaskSnapshot {
    const { task, state } = runtime;
    const { retry } = task;
    const { paused } = state;
    return Object.freeze({
        name: task.name,
        ...(task.group === undefined ? {} : { group: task.group }),
        trigger: task.trigger,
        status: statusOf(runtime),
        overlap: task.overlap,
        ...(retry === undefined ? {} : { retry: Object.freeze({ ...retry }) }),
        ...(task.timeoutMs === undefined ? {} : { timeoutMs: task.timeoutMs }),
        ...(task.pauseAfterFailures === undefined ? {} : { pauseAfterFailures: task.pauseAfterFailures }),
        ...(task.catchUp === undefined ? {} : { catchUp: task.catchUp }),
        ...(task.catchUpWithinMs === undefined ? {} : { catchUpWithinMs: task.catchUpWithinMs }),
        runCount: state.runCount,
        consecutiveFailures: state.consecutiveFailures,
        ...(paused === undefined ? {} : { pause: Object.freeze({ reason: paused.reason, at: new Date(paused.at) }) }),
        ...(runtime.nextRunAt === undefined ? {} : { nextRunAt: new Date(runtime.nextRunAt) }),
        ...(state.lastRun === undefined ? {} : { lastRun: state.lastRun }),
        ...(state.lastSuccess === undefined ? {} : { lastSuccess: state.lastSuccess }),
        ...(state.lastFailure === undefined ? {} : { lastFailure: state.lastFailure })
    });
}
