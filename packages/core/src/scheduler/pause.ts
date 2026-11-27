import type { SchedulerContext } from './context.ts';
import type { Dispatcher } from './dispatcher.ts';
import type { Planner } from './planner.ts';
import type { TaskRuntime } from './runtime.ts';

export interface PauseDeps {
    readonly ctx: SchedulerContext;
    readonly planner: Planner;
    readonly dispatcher: Pick<Dispatcher, 'dropPending'>;
}

/**
 * Stops a task's automatic runs. The order is fixed: mark it paused, announce it (`task:paused`),
 * then drop its pending runs, so listeners see the pause before the `run:skipped` events it causes
 * and nothing dropped can start or count again. Returns false if it was already paused.
 */
export function pauseTask(deps: PauseDeps, runtime: TaskRuntime): boolean {
    if (runtime.state.paused) return false;
    const name = runtime.task.name;
    runtime.state.paused = true;
    deps.ctx.events.emit('task:paused', { task: name });
    deps.planner.disarm(runtime);
    deps.dispatcher.dropPending(runtime, 'paused');
    deps.ctx.log('info', 'paused', name);
    return true;
}

/** Lets a paused task run again, planning its next run from now. Returns false if it wasn't paused. */
export function resumeTask(deps: PauseDeps, runtime: TaskRuntime): boolean {
    if (!runtime.state.paused) return false;
    runtime.state.paused = false;
    deps.planner.arm(runtime);
    deps.ctx.events.emit('task:resumed', { task: runtime.task.name });
    deps.ctx.log('info', 'resumed', runtime.task.name);
    return true;
}
