import type { RunRecord } from '../run/types.ts';

/**
 * The durable part of a task's state: plain, JSON-safe data that a persistent store can save and
 * load as-is (Phase 3). Everything that only makes sense inside one process (timers, attempts in
 * progress, queues, retries, fan-in joins holding action results) stays on the scheduler's runtime.
 */
export interface TaskState {
    /** `pause()`d: no automatic runs until `resume()`. */
    paused: boolean;
    /** Attempts finished, of every outcome. */
    runCount: number;
    /** When the most recent scheduled run was due, epoch ms: where the planner's search continues. */
    lastScheduledFor?: number;
    /**
     * Times the schedule's timer has fired, for `times`. Occurrences skipped by `overlap` count; startup and
     * manual runs don't.
     */
    occurrences: number;
    /** The most recent finished attempt. */
    lastRun?: RunRecord;
}

/** The state of a task that has never run. */
export function initialTaskState(): TaskState {
    return { paused: false, runCount: 0, occurrences: 0 };
}
