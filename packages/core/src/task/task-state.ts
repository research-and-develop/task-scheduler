import type { RunRecord } from '../run/types.ts';

/**
 * Why a task is paused:
 * - `user`: `pause()` or `pauseGroup()`;
 * - `failures`: it reached its `pauseAfterFailures` limit.
 */
export type PauseReason = 'user' | 'failures';

/**
 * The durable part of a task's state: plain, JSON-safe data that a persistent store can save and
 * load as-is (Phase 3). Everything that only makes sense inside one process (timers, attempts in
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
}

/** The state of a task that has never run. */
export function initialTaskState(): TaskState {
    return { runCount: 0, occurrences: 0, consecutiveFailures: 0 };
}
