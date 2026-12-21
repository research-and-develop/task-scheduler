import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { RunRecord } from '../run/types.ts';
import type { TaskPatch } from '../task/patch.ts';
import type { TaskSnapshot } from '../task/snapshot.ts';
import { taskName, type TaskName, type TriggerOptionsFor } from '../task/define.ts';
import { parseTriggerOptions } from '../task/trigger-options.ts';
import type { SchedulerContext } from './context.ts';
import type { Dispatcher } from './dispatcher.ts';
import type { Lifecycle } from './lifecycle.ts';
import { pauseTask, resumeTask } from './pause.ts';
import type { Planner } from './planner.ts';
import type { TaskRuntime } from './runtime.ts';
import { updateTask } from './update.ts';

/** Runtime control of tasks. Part of the `Scheduler` interface. */
export interface SchedulerControls {
    /**
     * Runs a task now (`trigger: 'manual'`), even if it is paused, subject to its `overlap` rule.
     * Resolves with the final attempt's record once the run (and any retries) ends, or `null` if
     * the run was skipped or dropped by `stop()`. Never rejects for a failed run; check `outcome`.
     *
     * `options.args` replaces `ctx.args` and `options.input` sets `ctx.input` (tasks with `after`
     * only), for this run and its retries. A key that is present overrides, even as `undefined`.
     * `ctx.chain` is empty for manual runs.
     *
     * Rejects with UNKNOWN_TASK, INVALID_ARGUMENT for bad options, or INVALID_STATE if the scheduler
     * isn't running or the task is disabled. Given a `TaskRef`, the options are typed.
     */
    trigger<T extends TaskName>(task: T, options?: TriggerOptionsFor<T>): Promise<RunRecord | null>;
    /**
     * Stops a task's automatic runs (schedule, startup, dependency) until `resume()`.
     * A run in progress finishes; queued runs and a pending retry are dropped. Does nothing if the task
     * is already paused, including by `pauseAfterFailures`. Throws UNKNOWN_TASK.
     */
    pause(task: TaskName): void;
    /**
     * Plans the task's next run from now on. Runs missed while paused are not made up. After a pause by
     * `pauseAfterFailures`, the failure count starts again from 0. Throws UNKNOWN_TASK.
     */
    resume(task: TaskName): void;
    /** Pauses every task in a group. Returns the names of the tasks that were paused by this call. */
    pauseGroup(group: string): string[];
    /** Resumes every task in a group. Returns the names of the tasks that were resumed by this call. */
    resumeGroup(group: string): string[];
    /**
     * Removes a task. A run in progress finishes and is recorded; its history stays in the store.
     * Throws UNKNOWN_TASK, or HAS_DEPENDENTS while other tasks run `after` it.
     */
    remove(task: TaskName): void;
    /** Aborts one run in progress; it ends as `cancelled` and isn't retried. False if no such run is in progress. */
    cancel(runId: string): boolean;
    /**
     * Changes a task in place and returns its new snapshot. A missing or `undefined` key leaves that part
     * as it is; `null` clears an optional key. The result is validated like `add()` (and the task graph
     * with it); if anything is wrong, nothing changes.
     *
     * - A new schedule, `after` or `when` drops runs waiting in a queue or for a slot (`run:skipped`,
     *   reason `updated`), clears half-collected fan-in, counts `times` from 0 again, and plans the next run.
     *   A retry already waiting stays. A change to `from`, `until` or `times` only plans again, keeping the count.
     * - Anything else (action, args, timeout, retry, ...) leaves the planned run alone and applies from the
     *   next attempt; a run in progress keeps its definition.
     * - A disabled task is enabled again. A paused task stays paused. Run counts, history and the failure
     *   count are kept. `runOnStart` applies at the next `start()`.
     *
     * Emits `task:updated`. Changes last for this process only: at every start, the code's definition
     * applies again, even with a state store (which keeps state, not definitions).
     * Throws UNKNOWN_TASK, INVALID_STATE while stopping or stopped, INVALID_ARGUMENT for a malformed patch,
     * INVALID_TASK or ScheduleError for an invalid result, and UNKNOWN_PARENT or DEPENDENCY_CYCLE.
     */
    update(task: TaskName, patch: TaskPatch): TaskSnapshot;
}

export interface ControlDeps {
    readonly ctx: SchedulerContext;
    readonly lifecycle: Lifecycle;
    readonly planner: Planner;
    readonly dispatcher: Dispatcher;
}

export function createControls({ ctx, lifecycle, planner, dispatcher }: ControlDeps): SchedulerControls {
    const { registry, events } = ctx;

    const pause = (runtime: TaskRuntime) => pauseTask({ ctx, planner, dispatcher }, runtime, 'user');
    const resume = (runtime: TaskRuntime) => resumeTask({ ctx, planner, dispatcher }, runtime);

    const inGroup = (group: string) => registry.all().filter(runtime => runtime.task.group === group);

    return {
        async trigger(task, options) {
            const name = taskName(task);
            if (!lifecycle.running) {
                throw new TaskSchedulerError(
                    ErrorCode.INVALID_STATE,
                    lifecycle.state === 'idle'
                        ? 'call start() before triggering tasks'
                        : `can't trigger tasks on a ${lifecycle.state} scheduler`,
                    { task: name }
                );
            }
            const runtime = registry.require(name);
            const overrides = parseTriggerOptions(options, runtime.task);
            if (runtime.disabled) {
                throw new TaskSchedulerError(ErrorCode.INVALID_STATE, `task "${name}" is disabled; see scheduler:error`, {
                    task: name
                });
            }
            return new Promise<RunRecord | null>(settled => {
                dispatcher.submit(runtime, {
                    trigger: 'manual',
                    scheduledFor: ctx.options.clock.now(),
                    parents: [],
                    input: overrides.input?.value,
                    ...(overrides.args === undefined ? {} : { args: overrides.args }),
                    attempt: 1,
                    settled
                });
            });
        },

        pause(task) {
            pause(registry.require(taskName(task)));
        },

        resume(task) {
            resume(registry.require(taskName(task)));
        },

        pauseGroup(group) {
            return inGroup(group).filter(pause).map(runtime => runtime.task.name);
        },

        resumeGroup(group) {
            return inGroup(group).filter(resume).map(runtime => runtime.task.name);
        },

        remove(task) {
            const name = taskName(task);
            const runtime = registry.require(name);
            const dependents = registry.children(name).map(child => `"${child.task.name}"`);
            if (dependents.length > 0) {
                throw new TaskSchedulerError(
                    ErrorCode.HAS_DEPENDENTS,
                    `task "${name}" can't be removed while ${dependents.join(', ')} run after it; remove those first`,
                    { task: name }
                );
            }
            runtime.removed = true;
            planner.disarm(runtime);
            dispatcher.dropPending(runtime);
            registry.remove(name);
            ctx.persist.removed(name);
            dispatcher.waiters.poke();
            events.emit('task:removed', { task: name });
            ctx.log('info', 'removed', name);
        },

        cancel(runId) {
            return dispatcher.cancel(runId);
        },

        update(task, patch) {
            return updateTask({ ctx, lifecycle, planner, dispatcher }, taskName(task), patch);
        }
    };
}
