import type { RunRecord } from '../run/types.ts';
import type { TaskTrigger } from './types.ts';

/** Where a task stands. When several apply, the first one in this list wins. */
export type TaskStatus =
    /** Switched off after an error in its schedule or a runaway loop; see `scheduler:error`. */
    | 'disabled'
    /** `pause()`d: no scheduled or dependency runs until `resume()`. */
    | 'paused'
    | 'running'
    /** A run failed and the next attempt is waiting. */
    | 'retrying'
    /** Due, and waiting for a free slot (`maxConcurrent`). */
    | 'queued'
    /** Its schedule has no more runs (a one-off that already ran or whose time passed). */
    | 'done'
    /** Waiting for its next run. */
    | 'idle';

/** A read-only view of a task for listings and dashboards. */
export interface TaskSnapshot {
    readonly name: string;
    readonly group?: string;
    readonly trigger: TaskTrigger;
    readonly status: TaskStatus;
    readonly runCount: number;
    readonly nextRunAt?: Date;
    readonly lastRun?: RunRecord;
}
