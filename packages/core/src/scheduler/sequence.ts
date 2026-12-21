import type { FinishedRun } from '../run/run-task.ts';
import type { RunRecord } from '../run/types.ts';
import type { PauseReason } from '../task/task-state.ts';
import { triggerChildren, type ChildDeps } from './children.ts';
import type { SchedulerContext } from './context.ts';
import { closeOccurrence } from './open-occurrences.ts';
import type { Planner } from './planner.ts';
import { isBusy, type PendingRun, type TaskRuntime } from './runtime.ts';

/** What ending a sequence (and settling an attempt) needs from the dispatcher. */
export interface SettleDeps extends ChildDeps {
    readonly planner: Planner;
    /** Starts an attempt without the overlap check (retries, queued runs). */
    start(runtime: TaskRuntime, run: PendingRun): void;
    /** Pauses a task through the same code as `pause()`. */
    pause(runtime: TaskRuntime, reason: PauseReason): void;
    /** Tells `settled()` waiters that pending work went down. */
    poke(): void;
}

/**
 * - `completed`: the final attempt finished and no retry follows.
 * - `abandoned`: a pending retry was given up (pause, remove, stop, the runaway guard). It ends
 *   quietly: no children run or skip, and it isn't counted toward `pauseAfterFailures`.
 */
export type SequenceEnd = 'completed' | 'abandoned';

/**
 * The one place a run request ends. A sequence is an attempt and its retries; it exists once its
 * first attempt has started. `final` is null when the request ended before any attempt started
 * (or the attempt produced nothing), and then only the caller and the queue are told.
 *
 * The order is fixed: bookkeeping (`lastSuccess`/`lastFailure`, the failure count), children, the
 * caller (`trigger()`), auto-pause, re-planning an `every` schedule, the queue, then `settled()` waiters. Auto-pause comes after the
 * caller has its result and before re-planning, so a task that just paused itself doesn't announce
 * a next run.
 */
export function endSequence(
    deps: SettleDeps,
    runtime: TaskRuntime,
    run: PendingRun,
    final: FinishedRun | null,
    how: SequenceEnd
): void {
    const completed = final !== null && how === 'completed';
    if (completed) {
        if (final.record.outcome === 'success') runtime.state.lastSuccess = final.record;
        else runtime.state.lastFailure = final.record;
    }
    const counted = completed && countSequence(deps.ctx, runtime, final.record);
    if (completed) {
        triggerChildren(deps, runtime, final);
    }
    // Ended by a stop (or a crash) without succeeding: the next start still owes this occurrence.
    const kept = !deps.ctx.isRunning() && !(completed && final.record.outcome === 'success');
    closeOccurrence(deps.ctx, runtime, run, kept);
    deps.ctx.persist.touch();
    run.settled?.(final?.record ?? null);

    const limit = runtime.task.pauseAfterFailures;
    if (counted && limit !== undefined && runtime.state.consecutiveFailures >= limit) {
        // Other sequences this drops end as abandoned; `paused` is already set, so they can't count again.
        deps.pause(runtime, 'failures');
    }

    const { trigger } = runtime.task;
    if (final !== null && trigger.kind === 'schedule' && trigger.schedule.kind === 'interval') {
        // `every` counts from the end of a run; the other kinds were re-planned when they came due.
        // The planner does nothing for a paused, disabled or removed task, or a stopped scheduler.
        deps.planner.arm(runtime);
    }

    startQueued(deps, runtime);
    deps.poke();
}

/**
 * Updates the failure count for a completed sequence: a success resets it, anything else adds one.
 * Nothing changes while the task is paused or removed or the scheduler isn't running (stop, or a
 * sequence that outlived a pause). Returns true when a failure was counted.
 */
function countSequence(ctx: SchedulerContext, runtime: TaskRuntime, record: RunRecord): boolean {
    if (runtime.state.paused !== undefined || runtime.removed || !ctx.isRunning()) {
        return false;
    }
    if (record.outcome === 'success') {
        runtime.state.consecutiveFailures = 0;
        return false;
    }
    runtime.state.consecutiveFailures++;
    return true;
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
