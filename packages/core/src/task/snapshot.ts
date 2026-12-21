import type { RunRecord } from '../run/types.ts';
import type { CatchUpPolicy } from './catch-up-options.ts';
import type { PauseReason } from './task-state.ts';
import type { OverlapPolicy, TaskTrigger } from './types.ts';

/** Where a task stands. When several apply, the first one in this list wins. */
export type TaskStatus =
    /** Switched off after an error in its schedule or a runaway loop; see `scheduler:error`. */
    | 'disabled'
    /** `pause()`d, or paused itself (`pauseAfterFailures`): no scheduled or dependency runs until `resume()`. */
    | 'paused'
    | 'running'
    /** A run failed and the next attempt is waiting. */
    | 'retrying'
    /** Due, and waiting for a free slot (`maxConcurrent`). */
    | 'queued'
    /** Its schedule has no more runs (a one-off that already ran or whose time passed, `until`, `times`). */
    | 'done'
    /** Waiting for its next run. */
    | 'idle';

/** A task's `retry` option as the scheduler reads it, with durations in milliseconds. */
export interface RetrySettings {
    readonly attempts: number;
    readonly delayMs: number;
    readonly backoff: 'fixed' | 'exponential';
    readonly maxDelayMs: number;
    readonly jitter: boolean;
}

/**
 * A read-only view of a task for listings and dashboards. Durations are milliseconds (`timeoutMs`);
 * use `describeTrigger(snapshot.trigger)` for words.
 */
export interface TaskSnapshot {
    readonly name: string;
    readonly group?: string;
    readonly trigger: TaskTrigger;
    readonly status: TaskStatus;
    readonly overlap: OverlapPolicy;
    readonly retry?: RetrySettings;
    readonly timeoutMs?: number;
    readonly pauseAfterFailures?: number;
    /** The task's `catchUp`, if given. */
    readonly catchUp?: CatchUpPolicy;
    /** The task's `catchUpWithin`, if given. */
    readonly catchUpWithinMs?: number;
    /** Attempts finished, of every outcome. */
    readonly runCount: number;
    /** Completed run sequences in a row that didn't succeed: `pauseAfterFailures` counts these. */
    readonly consecutiveFailures: number;
    /** Present while paused: why, and since when. */
    readonly pause?: { readonly reason: PauseReason; readonly at: Date };
    readonly nextRunAt?: Date;
    /** The most recent finished attempt, of any outcome. */
    readonly lastRun?: RunRecord;
    /** The final attempt of the latest run sequence that succeeded. */
    readonly lastSuccess?: RunRecord;
    /** The final attempt of the latest completed run sequence that didn't succeed. Given-up sequences don't set it. */
    readonly lastFailure?: RunRecord;
}
