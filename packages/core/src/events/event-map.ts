import type { LogEntry } from '../log/logger.ts';
import type { RunRecord, RunTrigger } from '../run/types.ts';
import type { TaskSnapshot } from '../task/snapshot.ts';
import type { PauseReason } from '../task/task-state.ts';

/** Every event a scheduler emits, with its listener arguments. */
export interface SchedulerEventMap {
    'scheduler:started': [];
    'scheduler:stopping': [];
    'scheduler:stopped': [];
    /**
     * A problem outside any run: a schedule that can't produce a next time, a store or logger
     * that failed, a throwing event listener. The scheduler keeps going.
     */
    'scheduler:error': [error: Error];
    'task:added': [task: TaskSnapshot];
    /** The task stopped running automatically: `pause()` (`user`) or its `pauseAfterFailures` limit (`failures`). */
    'task:paused': [event: TaskPausedEvent];
    'task:resumed': [event: { readonly task: string }];
    /** `update()` changed the task; this is its new snapshot. */
    'task:updated': [task: TaskSnapshot];
    /** The task is gone from `list()`. A run still in progress finishes and is recorded. */
    'task:removed': [event: { readonly task: string }];
    /** A task's next run was planned. */
    'task:scheduled': [event: { readonly task: string; readonly at: Date }];
    'run:started': [run: RunRecord];
    /** A run ended; check `run.outcome`. */
    'run:finished': [run: RunRecord];
    /** A run failed or timed out and will be tried again at `at` as attempt number `attempt`. */
    'run:retrying': [event: { readonly task: string; readonly runId: string; readonly attempt: number; readonly at: Date }];
    /** A run that would have started didn't. */
    'run:skipped': [event: RunSkippedEvent];
    /** An action called `ctx.log()`. */
    'run:log': [event: { readonly task: string; readonly runId: string; readonly entry: LogEntry }];
}

export type SchedulerEvent = keyof SchedulerEventMap;

export interface TaskPausedEvent {
    readonly task: string;
    readonly reason: PauseReason;
}

/** Why a run was skipped. Every list of reasons derives from this object, so a new one can't be missed. */
export const SkipReason = {
    /** The task was still busy and its `overlap` is `'skip'`. */
    OVERLAP: 'overlap',
    /** `overlap: 'queue'` and 100 runs were already waiting. */
    QUEUE_FULL: 'queue-full',
    /** The task is paused (or was paused while this run waited). */
    PAUSED: 'paused',
    /** A parent run in `after` didn't succeed. */
    PARENT_FAILED: 'parent-failed',
    /** `update()` changed the task's trigger while the run waited in a queue or for a slot. */
    UPDATED: 'updated',
    /** It came due while the scheduler wasn't running (or a stop or crash cut it short), and isn't made up. */
    MISSED: 'missed'
} as const;

/**
 * - `overlap`: the task was still busy and its `overlap` is `'skip'`.
 * - `queue-full`: `overlap: 'queue'` and 100 runs were already waiting.
 * - `paused`: the task is paused (or was paused while this run waited).
 * - `parent-failed`: a parent run in `after` didn't succeed.
 * - `updated`: `update()` changed the task's trigger while the run waited in a queue or for a slot.
 * - `missed`: it came due while the scheduler wasn't running, or a stop or crash cut it short, and `catchUp`
 *   doesn't make it up. Emitted at start, once per task, with the start report's line instead of a log line of its own.
 */
export type SkipReason = (typeof SkipReason)[keyof typeof SkipReason];

export interface RunSkippedEvent {
    readonly task: string;
    readonly reason: SkipReason;
    readonly trigger: RunTrigger;
    /** The parent runs involved, for dependency runs. */
    readonly parentRunIds?: readonly string[];
}
