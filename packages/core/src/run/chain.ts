import { invariant } from '../util/invariant.ts';
import type { RunRecord, RunSummary } from './types.ts';

/** A finished, successful run together with what it returned and the chain that led to it. */
export interface ChainLink {
    readonly record: RunRecord;
    readonly result: unknown;
    readonly chain: readonly RunSummary[];
}

/**
 * The chain a child run sees: its parent first, then the parent's own ancestors.
 * Built from this specific chain of runs, so a parent running again later doesn't change it.
 */
export function extendChain(parent: ChainLink): readonly RunSummary[] {
    const { record } = parent;
    invariant(
        record.finishedAt !== undefined && record.durationMs !== undefined,
        'only finished runs can be part of a chain'
    );
    const summary: RunSummary = Object.freeze({
        id: record.id,
        task: record.task,
        startedAt: record.startedAt,
        finishedAt: record.finishedAt,
        durationMs: record.durationMs,
        result: parent.result
    });
    return Object.freeze([summary, ...parent.chain]);
}
