import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { SkipReason } from '../events/event-map.ts';
import type { ChainLink } from '../run/chain.ts';
import type { FinishedRun } from '../run/run-task.ts';
import type { RunRecord } from '../run/types.ts';
import { parentsOf } from '../task/graph.ts';
import { retryDelayMs } from '../task/retry.ts';
import type { SchedulerContext } from './context.ts';
import type { Planner } from './planner.ts';
import { isBusy, type PendingRun, type TaskRuntime } from './runtime.ts';

/** What settling needs from the dispatcher. */
export interface SettleDeps {
    readonly ctx: SchedulerContext;
    readonly planner: Planner;
    /** Asks for a run, applying pause and overlap rules. */
    submit(runtime: TaskRuntime, run: PendingRun): void;
    /** Starts an attempt without the overlap check (retries, queued runs). */
    start(runtime: TaskRuntime, run: PendingRun): void;
    skip(runtime: TaskRuntime, run: PendingRun, reason: SkipReason): void;
}

/**
 * Everything that happens after an attempt ends: bookkeeping, the `run:finished` event, history,
 * then either a retry or the end of the run sequence.
 */
export function settleRun(deps: SettleDeps, runtime: TaskRuntime, run: PendingRun, finished: FinishedRun): void {
    const { ctx } = deps;
    const { record } = finished;
    const name = runtime.task.name;
    runtime.runCount++;
    runtime.lastRun = record;
    if (record.outcome === 'success') {
        ctx.log('debug', `run ${record.id} succeeded in ${record.durationMs} ms`, name);
    } else {
        ctx.log('error', `run ${record.id} ended with ${record.outcome}: ${record.error?.message ?? ''}`, name);
    }
    ctx.events.emit('run:finished', record);
    recordRun(ctx, record);

    if (shouldRetry(ctx, runtime, run, record)) {
        scheduleRetry(deps, runtime, run, finished);
    } else {
        finishSequence(deps, runtime, run, finished);
    }
}

/** Gives up on a task's pending retries (pause, remove, stop): each sequence ends with its failed attempt. */
export function abandonRetries(deps: SettleDeps, runtime: TaskRuntime): void {
    for (const retry of [...runtime.retries]) {
        retry.timer.cancel();
        runtime.retries.delete(retry);
        finishSequence(deps, runtime, retry.next, retry.failed);
    }
}

/** Gives up on a retry that was waiting for a slot (`maxConcurrent`): its sequence ends with the failed attempt. */
export function abandonWaitingRetry(deps: SettleDeps, runtime: TaskRuntime, run: PendingRun, failed: FinishedRun): void {
    finishSequence(deps, runtime, run, failed);
}

function shouldRetry(ctx: SchedulerContext, runtime: TaskRuntime, run: PendingRun, record: RunRecord): boolean {
    const policy = runtime.task.retry;
    return (
        policy !== undefined &&
        (record.outcome === 'failure' || record.outcome === 'timeout') &&
        run.attempt < policy.attempts &&
        ctx.isRunning() &&
        !runtime.paused &&
        !runtime.disabled &&
        !runtime.removed
    );
}

function scheduleRetry(deps: SettleDeps, runtime: TaskRuntime, run: PendingRun, finished: FinishedRun): void {
    const { ctx, planner } = deps;
    const policy = runtime.task.retry;
    if (policy === undefined) return;
    const at = ctx.options.clock.now() + retryDelayMs(policy, run.attempt, ctx.options.random);
    const next: PendingRun = { ...run, attempt: run.attempt + 1, scheduledFor: at, previous: finished };
    const retry = {
        next,
        failed: finished,
        timer: planner.setRetryTimer(at, () => {
            runtime.retries.delete(retry);
            deps.start(runtime, next);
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

/** The run sequence (all its attempts) is over: re-plan `every` schedules, trigger children, start the next queued run. */
function finishSequence(deps: SettleDeps, runtime: TaskRuntime, run: PendingRun, finished: FinishedRun): void {
    const { trigger } = runtime.task;
    if (trigger.kind === 'schedule' && trigger.schedule.kind === 'interval') {
        // `every` counts from the end of a run; the other kinds were re-planned when they came due.
        deps.planner.arm(runtime);
    }
    triggerChildren(deps, runtime, finished);
    run.settled?.(finished.record);

    if (!isBusy(runtime) && deps.ctx.isRunning()) {
        const queued = runtime.queue.shift();
        if (queued !== undefined) {
            deps.start(runtime, queued);
        }
    }
}

/**
 * Children run once each of their parents has succeeded since the child last ran (a single parent
 * is the simple case of this). A parent that didn't succeed drops its pending success.
 */
function triggerChildren(deps: SettleDeps, runtime: TaskRuntime, finished: FinishedRun): void {
    const name = runtime.task.name;
    const now = deps.ctx.options.clock.now();
    for (const child of deps.ctx.registry.children(name)) {
        if (finished.record.outcome !== 'success') {
            child.joins.delete(name);
            deps.skip(child, { trigger: 'dependency', scheduledFor: now, parents: [finished], attempt: 1 }, 'parent-failed');
            continue;
        }
        child.joins.set(name, finished);
        const parents = parentsOf(child.task);
        if (parents.every(parent => child.joins.has(parent))) {
            const links = parents.map(parent => child.joins.get(parent)) as ChainLink[];
            child.joins.clear();
            deps.submit(child, { trigger: 'dependency', scheduledFor: now, parents: links, attempt: 1 });
        }
    }
}

function recordRun(ctx: SchedulerContext, record: RunRecord): void {
    const report = (error: unknown) =>
        ctx.reportError(
            new TaskSchedulerError(ErrorCode.INTERNAL, 'the store failed to record a run', { task: record.task, cause: error }),
            record.task
        );
    try {
        const pending = ctx.options.store.recordRun(record);
        if (pending instanceof Promise) {
            pending.catch(report);
        }
    } catch (error) {
        report(error);
    }
}
