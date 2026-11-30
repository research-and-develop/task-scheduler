import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import { validateGraph } from '../task/graph.ts';
import { normalizeTask } from '../task/normalize.ts';
import { applyTaskPatch } from '../task/patch.ts';
import type { TaskSnapshot } from '../task/snapshot.ts';
import type { TaskTrigger } from '../task/types.ts';
import type { SchedulerContext } from './context.ts';
import type { Dispatcher } from './dispatcher.ts';
import type { Lifecycle } from './lifecycle.ts';
import type { Planner } from './planner.ts';
import { isBusy, snapshot, type TaskRuntime } from './runtime.ts';

export interface UpdateDeps {
    readonly ctx: SchedulerContext;
    readonly lifecycle: Lifecycle;
    readonly planner: Planner;
    readonly dispatcher: Pick<Dispatcher, 'dropPending'>;
}

/**
 * How an update changes what triggers the task:
 * - `trigger`: a different schedule (bounds aside), trigger kind, `after` or `when`;
 * - `bounds`: only the schedule's `from`, `until` or `times`;
 * - `none`: the trigger is the same (`runOnStart` doesn't count; it applies at the next `start()`).
 */
type TriggerChange = 'trigger' | 'bounds' | 'none';

function compareTriggers(before: TaskTrigger, after: TaskTrigger): TriggerChange {
    const parts = (trigger: TaskTrigger) => {
        if (trigger.kind === 'after') {
            return { what: JSON.stringify([trigger.parents, trigger.fanIn, trigger.when]), bounds: '' };
        }
        const { from, until, times, ...rest } = trigger.schedule as { from?: number; until?: number; times?: number };
        return { what: JSON.stringify(rest), bounds: JSON.stringify([from, until, times]) };
    };
    const a = parts(before);
    const b = parts(after);
    if (before.kind !== after.kind || a.what !== b.what) return 'trigger';
    return a.bounds === b.bounds ? 'none' : 'bounds';
}

/**
 * Plans the task's next run after an update. Cron, window and one-off schedules are re-armed at once,
 * even while busy, because only their own timer would re-arm them. An `every` schedule is re-armed now
 * only if the task is free; otherwise the run that keeps it busy re-arms it when it ends, so `every`
 * still counts from the end of a run. A task with `after` has no timer.
 */
function replan(planner: Planner, runtime: TaskRuntime): void {
    const { trigger } = runtime.task;
    planner.disarm(runtime);
    if (trigger.kind === 'schedule' && (trigger.schedule.kind !== 'interval' || !isBusy(runtime))) {
        planner.arm(runtime);
    }
}

/**
 * `update(name, patch)`: merges the patch onto the task's definition, validates the result (and, on a
 * running scheduler, the task graph with it), then swaps it in. If anything throws, nothing changes.
 *
 * An attempt uses the definition that is current when it starts; one in progress keeps its own. Retry
 * decisions use the `retry` policy current when an attempt ends, and a retry already waiting stays.
 */
export function updateTask(deps: UpdateDeps, name: string, patch: unknown): TaskSnapshot {
    const { ctx, lifecycle, planner, dispatcher } = deps;
    if (lifecycle.state === 'stopping' || lifecycle.state === 'stopped') {
        throw new TaskSchedulerError(ErrorCode.INVALID_STATE, `can't update tasks on a ${lifecycle.state} scheduler`, { task: name });
    }
    const runtime = ctx.registry.require(name);
    const definition = applyTaskPatch(ctx.registry.raw(name), patch, name);
    const task = normalizeTask(definition);
    if (lifecycle.running) {
        // Before start the whole graph is checked in start().
        validateGraph(new Map(ctx.registry.definitions()).set(name, task), [task]);
    }

    const change = compareTriggers(runtime.task.trigger, task.trigger);
    ctx.registry.replace(task, definition);

    // Any update re-enables a disabled task: the way to recover from NO_NEXT_RUN or the runaway guard.
    // If the cause is still there, planning disables it again with a fresh scheduler:error.
    const reenabled = runtime.disabled;
    if (reenabled) {
        runtime.disabled = false;
        runtime.done = false;
        runtime.recentStarts = [];
    }
    if (change === 'trigger') {
        // Runs waiting for the old trigger no longer belong; a retry continues its sequence and stays.
        dispatcher.dropPending(runtime, 'updated', true);
        runtime.joins.clear();
        runtime.state.occurrences = 0;
        delete runtime.state.lastScheduledFor;
    }
    if (lifecycle.running && (change !== 'none' || reenabled)) {
        replan(planner, runtime);
    }

    const updated = snapshot(runtime);
    ctx.events.emit('task:updated', updated);
    ctx.log('info', change === 'none' ? 'updated' : `updated; ${change === 'trigger' ? 'new trigger' : 'new bounds'}`, name);
    return updated;
}
