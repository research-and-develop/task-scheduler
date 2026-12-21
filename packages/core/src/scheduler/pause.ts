import type { PauseReason } from '../task/task-state.ts';
import type { SchedulerContext } from './context.ts';
import type { Dispatcher } from './dispatcher.ts';
import { clearOccurrences } from './open-occurrences.ts';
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
 * and nothing dropped can start or count again. Returns false if it was already paused, whatever
 * the reason: pausing a task that paused itself keeps reason `failures`.
 */
export function pauseTask(deps: PauseDeps, runtime: TaskRuntime, reason: PauseReason): boolean {
    if (runtime.state.paused !== undefined) return false;
    const name = runtime.task.name;
    runtime.state.paused = { reason, at: deps.ctx.options.clock.now() };
    deps.ctx.persist.touch();
    deps.ctx.events.emit('task:paused', { task: name, reason });
    deps.planner.disarm(runtime);
    deps.dispatcher.dropPending(runtime, 'paused');
    if (reason === 'failures') {
        deps.ctx.log('warn', `paused after ${runtime.state.consecutiveFailures} failed runs in a row`, name);
    } else {
        deps.ctx.log('info', 'paused', name);
    }
    return true;
}

/**
 * Lets a paused task run again, planning its next run from now. After a pause for `failures` the
 * failure count starts again from 0; after a `user` pause it is kept, so pausing and resuming by hand
 * doesn't wipe a streak. Nothing from before is owed: time spent paused isn't missed, and occurrences
 * the pause cut short aren't made up. Returns false if it wasn't paused.
 */
export function resumeTask(deps: PauseDeps, runtime: TaskRuntime): boolean {
    const { paused } = runtime.state;
    if (paused === undefined) return false;
    delete runtime.state.paused;
    if (paused.reason === 'failures') {
        runtime.state.consecutiveFailures = 0;
    }
    if (runtime.task.trigger.kind === 'schedule') runtime.state.coveredUntil = deps.ctx.options.clock.now();
    clearOccurrences(deps.ctx, runtime);
    deps.planner.arm(runtime);
    deps.ctx.events.emit('task:resumed', { task: runtime.task.name });
    deps.ctx.log('info', 'resumed', runtime.task.name);
    return true;
}
