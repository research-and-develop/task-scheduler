import type { SchedulerContext } from './context.ts';
import type { PendingRun, TaskRuntime } from './runtime.ts';

/**
 * Open occurrences: scheduled (or catch-up) occurrences whose run was asked for but not dealt with yet.
 * The runtime counts the requests per occurrence time, since `overlap: 'allow'` or `'queue'` can have
 * several; `state.openSince` is the earliest, saved so that the next start makes it up or reports it.
 *
 * An occurrence is dealt with when its request is skipped, or its sequence ends, while the scheduler
 * runs. One that ends because the scheduler is stopping (dropped, cut off by the grace period, failed
 * without a retry) stays open unless it succeeded: the next start still owes it. A crash keeps
 * whatever was saved last.
 */

/** A run for an occurrence was asked for. Runs without an occurrence (startup, manual, dependency) aren't tracked. */
export function openOccurrence(ctx: SchedulerContext, runtime: TaskRuntime, run: PendingRun): void {
    const at = run.occurrence;
    if (at === undefined) return;
    runtime.open.set(at, (runtime.open.get(at) ?? 0) + 1);
    sync(ctx, runtime);
}

/**
 * A run request ended: skipped, or its sequence ended. `kept` leaves the occurrence open for the next
 * start (see above). A request the open count no longer knows (one that outlived `resume()`) changes nothing.
 */
export function closeOccurrence(ctx: SchedulerContext, runtime: TaskRuntime, run: PendingRun, kept: boolean): void {
    const at = run.occurrence;
    const count = at === undefined ? undefined : runtime.open.get(at);
    if (at === undefined || count === undefined || kept) return;
    if (count > 1) runtime.open.set(at, count - 1);
    else runtime.open.delete(at);
    sync(ctx, runtime);
}

/** Forgets every open occurrence: `resume()`, or the catch-up decision at start, dealt with them. */
export function clearOccurrences(ctx: SchedulerContext, runtime: TaskRuntime): void {
    runtime.open.clear();
    sync(ctx, runtime);
}

/** Opens the occurrence a restored task still owes, so `openSince` stays the earliest of what is open. */
export function seedOccurrence(runtime: TaskRuntime): void {
    const at = runtime.state.openSince;
    if (at !== undefined && runtime.open.size === 0) runtime.open.set(at, 1);
}

function sync(ctx: SchedulerContext, runtime: TaskRuntime): void {
    let first: number | undefined;
    for (const at of runtime.open.keys()) {
        if (first === undefined || at < first) first = at;
    }
    if (first === undefined) delete runtime.state.openSince;
    else runtime.state.openSince = first;
    ctx.persist.touch();
}
