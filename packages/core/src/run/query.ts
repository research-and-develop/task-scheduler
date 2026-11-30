import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { RunOutcome, RunRecord, RunTrigger } from './types.ts';

/** Filters for `scheduler.history()`. Results are newest first, in the order runs were recorded (when they finished). */
export interface RunQuery {
    /** One task, or several. An empty list matches nothing. */
    readonly task?: string | readonly string[];
    readonly outcome?: RunOutcome;
    readonly trigger?: RunTrigger;
    /** Runs that started at or after this (inclusive). A filter, not a way to page. */
    readonly since?: Date;
    /** Runs that started before this (exclusive). Not called `until`, which is inclusive on schedules. */
    readonly before?: Date;
    /** The `next` of a previous page: continue with the matching runs recorded before it. */
    readonly cursor?: string;
    /** 1 to 1000. Default 100. */
    readonly limit?: number;
}

/** One page of `history()`. `next` is there only when older matching runs exist; pass it as `cursor`. */
export interface HistoryPage {
    readonly runs: RunRecord[];
    readonly next?: string;
}

/** A `RunQuery` as a store receives it: checked, with every task name in `tasks` and times in epoch ms. */
export interface StoreQuery {
    readonly tasks?: readonly string[];
    readonly outcome?: RunOutcome;
    readonly trigger?: RunTrigger;
    /** Epoch ms, compared with `startedAt`, inclusive. */
    readonly since?: number;
    /** Epoch ms, compared with `startedAt`, exclusive. */
    readonly before?: number;
    /** Opaque: made and read back by the store. */
    readonly cursor?: string;
    readonly limit: number;
}

export const DEFAULT_HISTORY_LIMIT = 100;
export const MAX_HISTORY_LIMIT = 1000;
const MAX_CURSOR_LENGTH = 512;
const KEYS = ['task', 'outcome', 'trigger', 'since', 'before', 'cursor', 'limit'];
const OUTCOMES: readonly RunOutcome[] = ['success', 'failure', 'timeout', 'cancelled'];
const TRIGGERS: readonly RunTrigger[] = ['schedule', 'startup', 'dependency', 'manual'];

function invalid(message: string): never {
    throw new TaskSchedulerError(ErrorCode.INVALID_ARGUMENT, `history(): ${message}`);
}

function instant(value: unknown, key: string): number {
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
        invalid(`"${key}" must be a valid Date, got ${JSON.stringify(value)}`);
    }
    return value.getTime();
}

/**
 * Checks a `history()` query and turns it into the store's canonical form. Throws INVALID_ARGUMENT.
 * Whether a cursor can be read is up to the store, which throws INVALID_ARGUMENT if it can't.
 */
export function parseRunQuery(query: unknown): StoreQuery {
    if (query === undefined) return { limit: DEFAULT_HISTORY_LIMIT };
    if (typeof query !== 'object' || query === null || Array.isArray(query)) {
        invalid(`the query must be an object like { task, limit }, got ${JSON.stringify(query)}`);
    }
    const unknown = Object.keys(query).filter(key => !KEYS.includes(key));
    if (unknown.length > 0) {
        invalid(`unknown option ${unknown.map(key => `"${key}"`).join(', ')}; use ${KEYS.map(key => `"${key}"`).join(', ')}`);
    }
    const q = query as Record<string, unknown>;
    const { task, outcome, trigger, cursor, limit = DEFAULT_HISTORY_LIMIT } = q;

    const tasks = task === undefined ? undefined : Array.isArray(task) ? [...(task as unknown[])] : [task];
    if (tasks !== undefined && !tasks.every(name => typeof name === 'string')) {
        invalid(`"task" must be a task name or a list of names, got ${JSON.stringify(task)}`);
    }
    if (outcome !== undefined && !OUTCOMES.includes(outcome as RunOutcome)) {
        invalid(`"outcome" must be one of ${OUTCOMES.join(', ')}, got ${JSON.stringify(outcome)}`);
    }
    if (trigger !== undefined && !TRIGGERS.includes(trigger as RunTrigger)) {
        invalid(`"trigger" must be one of ${TRIGGERS.join(', ')}, got ${JSON.stringify(trigger)}`);
    }
    const since = q.since === undefined ? undefined : instant(q.since, 'since');
    const before = q.before === undefined ? undefined : instant(q.before, 'before');
    if (since !== undefined && before !== undefined && since >= before) {
        invalid('"since" must be before "before"');
    }
    if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > MAX_CURSOR_LENGTH)) {
        invalid(`"cursor" must be the "next" of a previous page`);
    }
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_HISTORY_LIMIT) {
        invalid(`"limit" must be a whole number from 1 to ${MAX_HISTORY_LIMIT}, got ${JSON.stringify(limit)}`);
    }
    return {
        ...(tasks === undefined ? {} : { tasks: tasks as string[] }),
        ...(outcome === undefined ? {} : { outcome: outcome as RunOutcome }),
        ...(trigger === undefined ? {} : { trigger: trigger as RunTrigger }),
        ...(since === undefined ? {} : { since }),
        ...(before === undefined ? {} : { before }),
        ...(cursor === undefined ? {} : { cursor: cursor as string }),
        limit
    };
}
