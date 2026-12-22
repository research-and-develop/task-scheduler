import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { FinishedRun } from '../run/run-task.ts';
import type { RunRecord } from '../run/types.ts';
import { isLocked } from '../store/lease.ts';
import { toStoredRun } from '../store/stored-run.ts';
import { retryDelayMs } from '../task/retry.ts';
import type { SchedulerContext } from './context.ts';
import type { PendingRetry, PendingRun, RetryRun, TaskRuntime } from './runtime.ts';
import { endSequence, type SettleDeps } from './sequence.ts';

export type { SettleDeps } from './sequence.ts';

/**
 * Everything that happens after an attempt ends: bookkeeping, the `run:finished` event, history,
 * then either a retry or the end of the run sequence.
 */
export function settleRun(deps: SettleDeps, runtime: TaskRuntime, run: PendingRun, finished: FinishedRun): void {
    const { ctx } = deps;
    const { record } = finished;
    const name = runtime.task.name;
    runtime.state.runCount++;
    runtime.state.lastRun = record;
    ctx.persist.touch();
    if (record.outcome === 'success') {
        ctx.log('debug', `run ${record.id} succeeded in ${record.durationMs} ms`, name);
    } else {
        // The error (with its stack) goes in meta, so a logger alone can report it in full.
        const meta = record.error === undefined ? undefined : { error: record.error };
        ctx.log('error', `run ${record.id} ended with ${record.outcome}: ${record.error?.message ?? ''}`, name, meta);
    }
    ctx.events.emit('run:finished', record);
    recordRun(ctx, record);

    if (shouldRetry(ctx, runtime, run, record)) {
        scheduleRetry(deps, runtime, run, finished);
    } else {
        endSequence(deps, runtime, run, finished, 'completed');
    }
}

/** Gives up on a task's retries waiting for their timer (pause, remove, stop): each sequence ends with its failed attempt. */
export function abandonRetries(deps: SettleDeps, runtime: TaskRuntime): void {
    for (const retry of [...runtime.retries]) {
        retry.timer.cancel();
        runtime.retries.delete(retry);
        abandonRetry(deps, runtime, retry.next);
    }
}

/** Gives up on one retry that hasn't started: its sequence ends quietly with the attempt that failed. */
export function abandonRetry(deps: SettleDeps, runtime: TaskRuntime, retry: RetryRun): void {
    endSequence(deps, runtime, retry, retry.previous, 'abandoned');
}

function shouldRetry(ctx: SchedulerContext, runtime: TaskRuntime, run: PendingRun, record: RunRecord): boolean {
    const policy = runtime.task.retry;
    return (
        policy !== undefined &&
        (record.outcome === 'failure' || record.outcome === 'timeout') &&
        record.error?.retryable !== false &&
        run.attempt < policy.attempts &&
        ctx.isRunning() &&
        runtime.state.paused === undefined &&
        !runtime.disabled &&
        !runtime.removed
    );
}

function scheduleRetry(deps: SettleDeps, runtime: TaskRuntime, run: PendingRun, finished: FinishedRun): void {
    const { ctx, planner } = deps;
    const policy = runtime.task.retry;
    if (policy === undefined) return;
    const at = ctx.options.clock.now() + retryDelayMs(policy, run.attempt, ctx.options.random);
    const next: RetryRun = { ...run, attempt: run.attempt + 1, scheduledFor: at, previous: finished };
    const retry: PendingRetry = {
        next,
        timer: planner.setRetryTimer(at, () => {
            // Gone if it was abandoned while it waited for the lease.
            if (runtime.retries.delete(retry)) deps.start(runtime, next);
        })
    };
    runtime.retries.add(retry);
    ctx.events.emit('run:retrying', { task: runtime.task.name, runId: finished.record.id, attempt: next.attempt, at: new Date(at) });
    ctx.log(
        'info',
        `attempt ${run.attempt} of ${policy.attempts} failed; retrying at ${new Date(at).toISOString()}`,
        runtime.task.name
    );
}

function recordRun(ctx: SchedulerContext, record: RunRecord): void {
    const failed = (error: unknown) => {
        if (ctx.persist.enabled && isLocked(error)) {
            ctx.persist.lost(error);
            return;
        }
        ctx.reportError(
            new TaskSchedulerError(ErrorCode.INTERNAL, 'the store failed to record a run', { task: record.task, cause: error }),
            record.task
        );
    };
    try {
        const pending = ctx.options.store.recordRun(toStoredRun(record));
        if (pending instanceof Promise) {
            ctx.persist.track(pending);
            pending.catch(failed);
        }
    } catch (error) {
        failed(error);
    }
}
