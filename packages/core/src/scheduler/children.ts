import type { SkipReason } from '../events/event-map.ts';
import { inputFrom, type ChainLink } from '../run/chain.ts';
import type { FinishedRun } from '../run/run-task.ts';
import { parentsOf } from '../task/graph.ts';
import type { SchedulerContext } from './context.ts';
import type { PendingRun, TaskRuntime } from './runtime.ts';

/** What triggering children needs from the dispatcher. */
export interface ChildDeps {
    readonly ctx: SchedulerContext;
    /** Asks for a run, applying pause and overlap rules. */
    submit(runtime: TaskRuntime, run: PendingRun): void;
    skip(runtime: TaskRuntime, run: PendingRun, reason: SkipReason): void;
}

/**
 * Runs the children of a task whose run sequence has completed, as each child's `when` asks:
 * - `succeeded`: joins this success; a failure drops the parent's pending success and skips the child
 *   (`parent-failed`);
 * - `failed`: a failure triggers the child right away, with no join; a success is ignored silently;
 * - `finished`: joins this run whatever its outcome; a newer finish replaces an older one.
 * A join runs the child once every parent has an entry, then starts over.
 */
export function triggerChildren(deps: ChildDeps, runtime: TaskRuntime, finished: FinishedRun): void {
    const name = runtime.task.name;
    const now = deps.ctx.options.clock.now();
    const succeeded = finished.record.outcome === 'success';
    for (const child of deps.ctx.registry.children(name)) {
        const { trigger } = child.task;
        const when = trigger.kind === 'after' ? trigger.when : 'succeeded';
        if (when === 'failed') {
            if (!succeeded) submitChild(deps, child, [finished], now);
        } else if (when === 'finished' || succeeded) {
            joinChild(deps, child, name, finished, now);
        } else {
            child.joins.delete(name);
            deps.skip(
                child,
                { trigger: 'dependency', scheduledFor: now, parents: [finished], input: undefined, attempt: 1 },
                'parent-failed'
            );
        }
    }
}

function joinChild(deps: ChildDeps, child: TaskRuntime, parent: string, link: ChainLink, now: number): void {
    child.joins.set(parent, link);
    const parents = parentsOf(child.task);
    if (parents.every(name => child.joins.has(name))) {
        const links = parents.map(name => child.joins.get(name)) as ChainLink[];
        child.joins.clear();
        submitChild(deps, child, links, now);
    }
}

function submitChild(deps: ChildDeps, child: TaskRuntime, links: readonly ChainLink[], now: number): void {
    deps.submit(child, {
        trigger: 'dependency',
        scheduledFor: now,
        parents: links,
        input: inputFrom(child.task.trigger, links),
        attempt: 1
    });
}
