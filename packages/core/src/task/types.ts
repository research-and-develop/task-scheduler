import type { LogLevel } from '../log/logger.ts';
import type { RunRecord, RunSummary, RunTrigger } from '../run/types.ts';
import type { Schedule, ScheduleInput } from '../schedule/types.ts';
import type { DurationInput } from '../time/duration.ts';
import type { RetryInput, RetryPolicy } from './retry.ts';

export interface LogInput {
    level?: LogLevel;
    message: string;
    meta?: Record<string, unknown>;
}

/** Everything an action receives. */
export interface ActionContext<Args = unknown, Input = unknown> {
    /** The task's `args`. */
    readonly args: Args;
    /**
     * What the parent run returned, when this run was triggered by `after`; otherwise undefined.
     * With `after: ['a', 'b']` it is `{ a: resultOfA, b: resultOfB }`.
     */
    readonly input: Input | undefined;
    /**
     * Aborted when the run times out or the scheduler stops. Pass it to fetch, timers, child
     * processes... Actions that ignore it keep running in the background after the run ends.
     */
    readonly signal: AbortSignal;
    readonly task: { readonly name: string; readonly group?: string };
    readonly run: {
        readonly id: string;
        readonly trigger: RunTrigger;
        /** 1 for the first try, 2 for the first retry, ... */
        readonly attempt: number;
        readonly scheduledFor: Date;
        readonly startedAt: Date;
    };
    /**
     * The parent runs that led to this one, nearest first: the direct parents in `after` order,
     * then their own parents, each run once.
     */
    readonly chain: readonly RunSummary[];
    /** Writes to the scheduler's logger (tagged with this task and run) and emits `run:log`. */
    log(entry: string | LogInput): Promise<void>;
}

/**
 * The work a task does. Return a value to succeed; it becomes `ctx.input` of tasks that run `after` this one.
 * Throw, or return an Error, to fail (`exitCode` on the error is used if present, else 1).
 */
export type ActionFn<Args = any, Result = unknown> = (ctx: ActionContext<Args>) => Result | Promise<Result>;

interface TaskBase<Args, Result> {
    /** Unique identity of the task: 1-80 characters of letters, digits, `_ . : -`. */
    name: string;
    action: ActionFn<Args, Result>;
    /** Passed to the action as `ctx.args`. */
    args?: Args;
    /** Free-form label for grouping in listings. */
    group?: string;
    /** Fail the run as `timeout` and abort `ctx.signal` after this long, e.g. `'30s'`. */
    timeout?: DurationInput;
    /** Try again after a failure or timeout, e.g. `{ attempts: 3, delay: '10s' }`. Not retried: cancelled runs. */
    retry?: RetryInput;
    /** What happens when the task is due while it is still busy with a previous run. Default `'skip'`. */
    overlap?: OverlapPolicy;
}

/**
 * - `skip`: drop the new run and emit `run:skipped` (reason `overlap`).
 * - `queue`: run it after the current one; up to 100 runs wait, later ones are skipped (`queue-full`).
 * - `allow`: start it alongside the current one.
 */
export type OverlapPolicy = 'skip' | 'queue' | 'allow';

/** A task that runs on its own schedule. */
export interface ScheduledTaskDefinition<Args = any, Result = unknown> extends TaskBase<Args, Result> {
    schedule: ScheduleInput;
    /** Also run once as soon as the scheduler starts. */
    runOnStart?: boolean;
    after?: never;
}

/**
 * A task that runs each time another task finishes successfully, receiving its result as `ctx.input`.
 * With a list, it runs once all listed tasks have succeeded since its last run.
 */
export interface DependentTaskDefinition<Args = any, Result = unknown> extends TaskBase<Args, Result> {
    /** Name of the parent task, or several names to wait for all of them. */
    after: string | readonly string[];
    schedule?: never;
    runOnStart?: never;
}

export type TaskDefinition<Args = any, Result = unknown> =
    | ScheduledTaskDefinition<Args, Result>
    | DependentTaskDefinition<Args, Result>;

/** How a task gets triggered, after validation. */
export type TaskTrigger =
    | { readonly kind: 'schedule'; readonly schedule: Schedule; readonly runOnStart: boolean }
    | {
          readonly kind: 'after';
          readonly parents: readonly string[];
          /** `after` was a list, so `ctx.input` is a record keyed by parent name. */
          readonly fanIn: boolean;
      };

/** A validated, frozen task definition. */
export interface NormalizedTask {
    readonly name: string;
    readonly group?: string;
    readonly action: ActionFn;
    readonly args: unknown;
    readonly timeoutMs?: number;
    readonly retry?: RetryPolicy;
    readonly overlap: OverlapPolicy;
    readonly trigger: TaskTrigger;
}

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
