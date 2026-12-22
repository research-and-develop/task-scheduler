import type { RunRecord } from '../run/types.ts';

/**
 * Why a task is paused:
 * - `user`: `pause()` or `pauseGroup()`;
 * - `failures`: it reached its `pauseAfterFailures` limit.
 */
export type PauseReason = 'user' | 'failures';

/**
 * The durable part of a task's state: plain, JSON-safe data that a state store saves and loads
 * as-is. Everything that only makes sense inside one process (timers, attempts in
 * progress, queues, retries, fan-in joins holding action results) stays on the scheduler's runtime.
 */
export interface TaskState {
    /** Set while paused: no automatic runs until `resume()`. `at` is epoch ms. */
    paused?: { readonly reason: PauseReason; readonly at: number };
    /** Attempts finished, of every outcome. */
    runCount: number;
    /** When the most recent scheduled run was due, epoch ms: where the planner's search continues. */
    lastScheduledFor?: number;
    /**
     * Times the schedule's timer has fired, for `times`. Occurrences skipped by `overlap` count; startup and
     * manual runs don't.
     */
    occurrences: number;
    /**
     * Completed sequences in a row that ended other than `success`, for `pauseAfterFailures`. A success
     * resets it. Sequences that end while the task is paused or removed, or the scheduler isn't running,
     * change nothing; so do abandoned ones.
     */
    consecutiveFailures: number;
    /** The most recent finished attempt. */
    lastRun?: RunRecord;
    /** The final attempt of the latest completed sequence that succeeded. */
    lastSuccess?: RunRecord;
    /** The final attempt of the latest completed sequence that didn't succeed. Abandoned sequences don't set it. */
    lastFailure?: RunRecord;
    /** Every occurrence of the schedule up to this instant (epoch ms) was dealt with. Stored; used by catch-up. */
    coveredUntil?: number;
    /** When the earliest occurrence that started but didn't finish was due, epoch ms. Stored; used by catch-up. */
    openSince?: number;
    /** The occurrence the last catch-up run made up, epoch ms, so it is never made up twice. Stored; used by catch-up. */
    catchUpTried?: number;
}

/**
 * The times that belong to the trigger. A different trigger starts them over (with `occurrences`), as
 * `update()` does. None can be later than now; if one is, the clock went backwards.
 */
export const SCHEDULE_TIMES = ['lastScheduledFor', 'coveredUntil', 'openSince', 'catchUpTried'] as const;

/** The state of a task that has never run. */
export function initialTaskState(): TaskState {
    return { runCount: 0, occurrences: 0, consecutiveFailures: 0 };
}
