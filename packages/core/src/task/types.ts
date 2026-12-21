import type { LogLevel } from '../log/logger.ts';
import type { RunSummary, RunTrigger } from '../run/types.ts';
import type { Schedule, ScheduleInput } from '../schedule/types.ts';
import type { DurationInput } from '../time/duration.ts';
import type { CatchUpPolicy } from './catch-up-options.ts';
import type { AfterInput } from './define.ts';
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
     * With `after: ['a', 'b']` it is `{ a: resultOfA, b: resultOfB }`. A parent that didn't succeed
     * (`when: 'finished'`) gives undefined; `when: 'failed'` runs always get undefined.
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
     * then their own parents, each run once. Each has an `outcome`; with `when: 'failed'`,
     * `chain[0]` is the parent run that failed.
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
    /**
     * The work the task does (see `ActionFn`). Declared as a method so a definition from `defineTask`, whose
     * action takes a more precisely typed `ctx`, can be passed to `add()`.
     */
    action(ctx: ActionContext<Args>): Result | Promise<Result>;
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
    /**
     * Pause the task after this many failed run sequences in a row (1 to 1000), as if `pause()` were called
     * (`task:paused` with reason `failures`). A success resets the count; `resume()` does too after such a
     * pause. The count and the pause survive restarts with a state store; without one, per process.
     */
    pauseAfterFailures?: number;
}

/**
 * When a task with `after` runs, judged when its parent's run sequence ends (after retries):
 * - `succeeded` (default): each time the parent succeeds; with several parents, once all have succeeded since the last run;
 * - `failed`: each time any listed parent fails (`failure`, `timeout` or `cancelled`), without waiting for the others;
 * - `finished`: each time the parent finishes, whatever the outcome; with several parents, once all have finished.
 */
export type DependencyCondition = 'succeeded' | 'failed' | 'finished';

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
    /**
     * With a state store, what `start()` does about runs missed while the scheduler wasn't running, including
     * a run a crash or `stop()` cut short: `'skip'` (default) reports them, `'once'` makes them up with one run
     * (trigger `catch-up`). Decided at `start()` (or when added to a running scheduler) only.
     */
    catchUp?: CatchUpPolicy;
    /**
     * With `catchUp: 'once'`: make up only runs missed within this long before now, e.g. `'6h'`. Older ones
     * are reported as with `'skip'`.
     */
    catchUpWithin?: DurationInput;
    after?: never;
    when?: never;
}

/**
 * A task that runs each time another task finishes successfully, receiving its result as `ctx.input`.
 * With a list, it runs once all listed tasks have succeeded since its last run. `when` changes that:
 * `'failed'` runs it when a parent fails, `'finished'` whatever the outcome.
 */
export interface DependentTaskDefinition<Args = any, Result = unknown> extends TaskBase<Args, Result> {
    /** The parent task, by name or `TaskRef`, or several to wait for all of them. */
    after: AfterInput;
    /** Which parent outcomes trigger the task. Default `'succeeded'`. */
    when?: DependencyCondition;
    schedule?: never;
    runOnStart?: never;
    catchUp?: never;
    catchUpWithin?: never;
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
          readonly when: DependencyCondition;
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
    readonly pauseAfterFailures?: number;
    readonly trigger: TaskTrigger;
    /** Absent: `'skip'`. Only on tasks with a schedule. */
    readonly catchUp?: CatchUpPolicy;
    readonly catchUpWithinMs?: number;
}
