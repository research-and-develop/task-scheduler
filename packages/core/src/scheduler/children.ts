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
 * Children run once each of their parents has succeeded since the child last ran (a single parent
 * is the simple case of this). A parent that didn't succeed drops its pending success.
 */
export function triggerChildren(deps: ChildDeps, runtime: TaskRuntime, finished: FinishedRun): void {
    const name = runtime.task.name;
    const now = deps.ctx.options.clock.now();
    for (const child of deps.ctx.registry.children(name)) {
        if (finished.record.outcome !== 'success') {
            child.joins.delete(name);
            deps.skip(
                child,
                { trigger: 'dependency', scheduledFor: now, parents: [finished], input: undefined, attempt: 1 },
                'parent-failed'
            );
            continue;
        }
        child.joins.set(name, finished);
        const parents = parentsOf(child.task);
        if (parents.every(parent => child.joins.has(parent))) {
            const links = parents.map(parent => child.joins.get(parent)) as ChainLink[];
            child.joins.clear();
            deps.submit(child, {
                trigger: 'dependency',
                scheduledFor: now,
                parents: links,
                input: inputFrom(child.task.trigger, links),
                attempt: 1
            });
        }
    }
}
