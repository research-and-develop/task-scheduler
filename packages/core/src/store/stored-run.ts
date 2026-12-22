import type { RunRecord } from '../run/types.ts';

/** Longest `error.message` and `error.stack` a store is given, in characters. */
export const MAX_MESSAGE = 2 * 1024;
export const MAX_STACK = 8 * 1024;

/** At most `max` characters, ending in `…` when cut, and never in half a surrogate pair. */
function cut(text: string, max: number): string {
    if (text.length <= max) return text;
    const last = text.charCodeAt(max - 2);
    const splitsPair = last >= 0xd800 && last <= 0xdbff;
    return `${text.slice(0, splitsPair ? max - 2 : max - 1)}…`;
}

/**
 * The record as stored: a huge error message or stack is cut, so one failure can't fill the store. Events,
 * snapshots and `ctx.chain` keep the full text. Returns the same object when there is nothing to cut.
 */
export function toStoredRun(run: RunRecord): RunRecord {
    const { error } = run;
    if (error === undefined) return run;
    const { message, stack } = error;
    const long = (text: unknown, max: number): text is string => typeof text === 'string' && text.length > max;
    if (!long(message, MAX_MESSAGE) && !long(stack, MAX_STACK)) return run;
    return {
        ...run,
        error: {
            ...error,
            ...(long(message, MAX_MESSAGE) ? { message: cut(message, MAX_MESSAGE) } : {}),
            ...(long(stack, MAX_STACK) ? { stack: cut(stack, MAX_STACK) } : {})
        }
    };
}

/**
 * Whether a stored value can serve as a run record: `id`, `task` and `startedAt`. Nothing else is checked, so
 * a record with an outcome or a trigger from a newer version still counts.
 */
export function isStoredRun(value: unknown): value is RunRecord {
    if (typeof value !== 'object' || value === null) return false;
    const { id, task, startedAt } = value as Record<string, unknown>;
    return typeof id === 'string' && typeof task === 'string' && typeof startedAt === 'string';
}
