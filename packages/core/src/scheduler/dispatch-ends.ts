import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { SkipReason } from '../events/event-map.ts';
import { closeOccurrence } from './open-occurrences.ts';
import { RUNAWAY_STARTS_PER_SECOND, skipMessage } from './run-guards.ts';
import { isRetry, type PendingRun, type TaskRuntime } from './runtime.ts';
import { endSequence } from './sequence.ts';
import { abandonRetry, type SettleDeps } from './settle.ts';

/**
 * The ways a run request ends without an attempt: skipped, dropped, or cut off by the runaway guard.
 * Split out of the dispatcher, which decides when they happen.
 */

/** Reports a run that won't happen (`run:skipped` plus a log line) and settles whoever waits on it. */
export function skipRun(deps: SettleDeps, runtime: TaskRuntime, run: PendingRun, reason: SkipReason): void {
    deps.ctx.events.emit('run:skipped', {
        task: runtime.task.name,
        reason,
        trigger: run.trigger,
        ...(run.parents.length === 0 ? {} : { parentRunIds: run.parents.map(parent => parent.record.id) })
    });
    const { level, message } = skipMessage(reason, run.trigger);
    deps.ctx.log(level, message, runtime.task.name);
    closeOccurrence(deps.ctx, runtime, run, !deps.ctx.isRunning());
    run.settled?.(null);
    deps.poke();
}

/**
 * Ends a run request that never started: a retry ends its sequence (abandoned) with the attempt
 * that failed; anything else had no sequence.
 */
export function endUnstarted(deps: SettleDeps, runtime: TaskRuntime, run: PendingRun): void {
    if (isRetry(run)) {
        abandonRetry(deps, runtime, run);
    } else {
        endSequence(deps, runtime, run, null, 'abandoned');
    }
}

/**
 * Far more starts per second than any schedule allows means a bug: disables the task, then
 * `dropPending` forgets its runs that haven't started.
 */
export function tripRunawayGuard(deps: SettleDeps, runtime: TaskRuntime, dropPending: (runtime: TaskRuntime) => void): void {
    deps.planner.disable(
        runtime,
        new TaskSchedulerError(
            ErrorCode.RUNAWAY_TASK,
            `task "${runtime.task.name}" started more than ${RUNAWAY_STARTS_PER_SECOND} times in one second and was disabled`,
            { task: runtime.task.name }
        )
    );
    dropPending(runtime);
}
