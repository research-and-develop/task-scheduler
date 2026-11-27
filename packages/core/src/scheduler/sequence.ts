import type { FinishedRun } from '../run/run-task.ts';
import { triggerChildren, type ChildDeps } from './children.ts';
import type { Planner } from './planner.ts';
import { isBusy, type PendingRun, type TaskRuntime } from './runtime.ts';

/** What ending a sequence (and settling an attempt) needs from the dispatcher. */
export interface SettleDeps extends ChildDeps {
    readonly planner: Planner;
    /** Starts an attempt without the overlap check (retries, queued runs). */
    start(runtime: TaskRuntime, run: PendingRun): void;
}

/**
 * - `completed`: the final attempt finished and no retry follows.
 * - `abandoned`: a pending retry was given up (pause, remove, stop, the runaway guard). It ends
 *   quietly: no children run or skip.
 */
export type SequenceEnd = 'completed' | 'abandoned';

/**
 * The one place a run request ends. A sequence is an attempt and its retries; it exists once its
 * first attempt has started. `final` is null when the request ended before any attempt started
 * (or the attempt produced nothing), and then only the caller and the queue are told.
 *
 * The order is fixed: children, the caller (`trigger()`), re-planning an `every` schedule, the queue.
 */
export function endSequence(
    deps: SettleDeps,
    runtime: TaskRuntime,
    run: PendingRun,
    final: FinishedRun | null,
    how: SequenceEnd
): void {
    if (final !== null && how === 'completed') {
        triggerChildren(deps, runtime, final);
    }
    run.settled?.(final?.record ?? null);

    const { trigger } = runtime.task;
    if (final !== null && trigger.kind === 'schedule' && trigger.schedule.kind === 'interval') {
        // `every` counts from the end of a run; the other kinds were re-planned when they came due.
        // The planner does nothing for a paused, disabled or removed task, or a stopped scheduler.
        deps.planner.arm(runtime);
    }

    startQueued(deps, runtime);
}

/**
 * Starts the next run waiting in the task's queue (`overlap: 'queue'`), if the task is free to run.
 * Not gated on `paused`: pausing empties the queue, so anything queued since is a manual run, and
 * manual runs ignore pause.
 */
function startQueued(deps: SettleDeps, runtime: TaskRuntime): void {
    if (!deps.ctx.isRunning() || isBusy(runtime) || runtime.disabled || runtime.removed) {
        return;
    }
    const queued = runtime.queue.shift();
    if (queued !== undefined) {
        deps.start(runtime, queued);
    }
}
