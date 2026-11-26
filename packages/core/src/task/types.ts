import type { LogLevel } from '../log/logger.ts';
import type { RunRecord, RunSummary, RunTrigger } from '../run/types.ts';
import type { Schedule, ScheduleInput } from '../schedule/types.ts';
import type { DurationInput } from '../time/duration.ts';

export interface LogInput {
    level?: LogLevel;
    message: string;
    meta?: Record<string, unknown>;
}

/** Everything an action receives. */
export interface ActionContext<Args = unknown, Input = unknown> {
    /** The task's `args`. */
    readonly args: Args;
    /** The parent run's result when this run was triggered by `after`; otherwise undefined. */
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
        readonly scheduledFor: Date;
        readonly startedAt: Date;
    };
    /** The parent runs that led to this one in the current chain, nearest first. */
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
}

/** A task that runs on its own schedule. */
export interface ScheduledTaskDefinition<Args = any, Result = unknown> extends TaskBase<Args, Result> {
    schedule: ScheduleInput;
    /** Also run once as soon as the scheduler starts. */
    runOnStart?: boolean;
    after?: never;
}

/** A task that runs each time another task finishes successfully, receiving its result as `ctx.input`. */
export interface DependentTaskDefinition<Args = any, Result = unknown> extends TaskBase<Args, Result> {
    /** Name of the parent task. */
    after: string;
    schedule?: never;
    runOnStart?: never;
}

export type TaskDefinition<Args = any, Result = unknown> =
    | ScheduledTaskDefinition<Args, Result>
    | DependentTaskDefinition<Args, Result>;

/** How a task gets triggered, after validation. */
export type TaskTrigger =
    | { readonly kind: 'schedule'; readonly schedule: Schedule; readonly runOnStart: boolean }
    | { readonly kind: 'after'; readonly parent: string };

/** A validated, frozen task definition. */
export interface NormalizedTask {
    readonly name: string;
    readonly group?: string;
    readonly action: ActionFn;
    readonly args: unknown;
    readonly timeoutMs?: number;
    readonly trigger: TaskTrigger;
}

export type TaskStatus =
    /** Waiting for its next run. */
    | 'idle'
    | 'running'
    /** Its schedule has no more runs (a one-off that already ran or whose time passed). */
    | 'done'
    /** Switched off after an error in its schedule; see `scheduler:error`. */
    | 'disabled';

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
