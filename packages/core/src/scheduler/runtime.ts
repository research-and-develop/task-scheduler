import type { ChainLink } from '../run/chain.ts';
import type { FinishedRun } from '../run/run-task.ts';
import type { RunRecord, RunTrigger } from '../run/types.ts';
import type { NormalizedTask, TaskSnapshot, TaskStatus } from '../task/types.ts';
import type { Timer } from '../time/clock.ts';

/** A run that was asked for but hasn't started: a due schedule, a parent's success, a manual trigger, a retry. */
export interface PendingRun {
    readonly trigger: RunTrigger;
    /** When it was due, epoch ms. */
    readonly scheduledFor: number;
    readonly parents: readonly ChainLink[];
    readonly attempt: number;
    /** For a retry: the attempt that failed. It becomes the sequence's result if the retry is dropped before it starts. */
    readonly previous?: FinishedRun;
    /** Called once when the run sequence ends: with the final attempt's record, or null if it never started. */
    readonly settled?: (record: RunRecord | null) => void;
}

/** A failed attempt waiting to be tried again. */
export interface PendingRetry {
    readonly timer: Timer;
    readonly next: PendingRun;
    /** The attempt that failed; it becomes the sequence's result if the retry is abandoned. */
    readonly failed: FinishedRun;
}

/** The scheduler's mutable bookkeeping for one task. Never handed out; `snapshot()` is the public view. */
export interface TaskRuntime {
    readonly task: NormalizedTask;
    disabled: boolean;
    paused: boolean;
    /** The schedule has no more runs. */
    done: boolean;
    removed: boolean;
    runCount: number;
    /** When the pending schedule timer fires. */
    nextRunAt?: number;
    timer?: Timer;
    /** When the most recent scheduled run was due: the planner's cursor. */
    lastScheduledFor?: number;
    lastRun?: RunRecord;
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
}

export function createRuntime(task: NormalizedTask): TaskRuntime {
    return {
        task,
        disabled: false,
        paused: false,
        done: false,
        removed: false,
        runCount: 0,
        recentStarts: [],
        active: 0,
        waiting: 0,
        retries: new Set(),
        queue: [],
        joins: new Map()
    };
}

/** Running, waiting to retry, or waiting for a slot: a new run would overlap. */
export function isBusy(runtime: TaskRuntime): boolean {
    return runtime.active > 0 || runtime.waiting > 0 || runtime.retries.size > 0;
}

export function statusOf(runtime: TaskRuntime): TaskStatus {
    if (runtime.disabled) return 'disabled';
    if (runtime.paused) return 'paused';
    if (runtime.active > 0) return 'running';
    if (runtime.retries.size > 0) return 'retrying';
    if (runtime.waiting > 0) return 'queued';
    if (runtime.done) return 'done';
    return 'idle';
}

export function snapshot(runtime: TaskRuntime): TaskSnapshot {
    const { task } = runtime;
    return Object.freeze({
        name: task.name,
        ...(task.group === undefined ? {} : { group: task.group }),
        trigger: task.trigger,
        status: statusOf(runtime),
        runCount: runtime.runCount,
        ...(runtime.nextRunAt === undefined ? {} : { nextRunAt: new Date(runtime.nextRunAt) }),
        ...(runtime.lastRun === undefined ? {} : { lastRun: runtime.lastRun })
    });
}
