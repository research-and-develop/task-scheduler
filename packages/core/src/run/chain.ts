import type { TaskTrigger } from '../task/types.ts';
import { invariant } from '../util/invariant.ts';
import type { RunRecord, RunSummary } from './types.ts';

/** A finished run together with what it returned (if it succeeded) and the chain that led to it. */
export interface ChainLink {
    readonly record: RunRecord;
    readonly result: unknown;
    readonly chain: readonly RunSummary[];
}

function summarize({ record, result }: ChainLink): RunSummary {
    invariant(
        record.finishedAt !== undefined && record.durationMs !== undefined && record.outcome !== undefined,
        'only finished runs can be part of a chain'
    );
    return Object.freeze({
        id: record.id,
        task: record.task,
        startedAt: record.startedAt,
        finishedAt: record.finishedAt,
        durationMs: record.durationMs,
        outcome: record.outcome,
        ...(record.error === undefined ? {} : { error: record.error }),
        result
    });
}

/**
 * The chain a child run sees: its direct parents in `after` order, then their ancestors, each run
 * once (two parents may share a grandparent run). Built from these specific runs, so a parent
 * running again later doesn't change it.
 */
export function extendChain(parents: readonly ChainLink[]): readonly RunSummary[] {
    const seen = new Set<string>();
    const chain: RunSummary[] = [];
    const add = (summary: RunSummary) => {
        if (!seen.has(summary.id)) {
            seen.add(summary.id);
            chain.push(summary);
        }
    };
    parents.forEach(parent => add(summarize(parent)));
    parents.forEach(parent => parent.chain.forEach(add));
    return Object.freeze(chain);
}

/**
 * `ctx.input` for a run: the parent's result for `after: 'a'`, a record keyed by parent name for
 * `after: [...]`, and undefined for runs that weren't started by parents (schedule, manual).
 * A parent that didn't succeed contributes undefined, and a `when: 'failed'` run always gets undefined.
 */
export function inputFrom(trigger: TaskTrigger, parents: readonly ChainLink[]): unknown {
    if (trigger.kind !== 'after' || trigger.when === 'failed' || parents.length === 0) {
        return undefined;
    }
    if (!trigger.fanIn) {
        return parents[0]?.result;
    }
    return Object.freeze(Object.fromEntries(parents.map(parent => [parent.record.task, parent.result])));
}
