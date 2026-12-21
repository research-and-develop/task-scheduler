import type { RunRecord } from '../run/types.ts';
import type { PauseReason, TaskState } from '../task/task-state.ts';

/**
 * The stored form of one task's state: `{ v: 1, trigger, bounds, ...TaskState }`. `trigger` and `bounds`
 * are the keys from `task/trigger-key.ts`, so a restart can tell whether the code changed the task's
 * trigger. Version 1 only ever gains optional fields, and readers ignore fields they don't know.
 */
export const STORED_STATE_VERSION = 1;

/** What a stored entry turned out to be. */
export type ParsedStoredTask =
    | { readonly kind: 'state'; readonly trigger: string; readonly bounds: string; readonly state: TaskState }
    /** Written by a newer version of the scheduler: left untouched. */
    | { readonly kind: 'newer'; readonly version: number }
    | { readonly kind: 'invalid'; readonly reason: string };

/** The JSON-safe value to store for a task. */
export function toStoredState(state: TaskState, trigger: string, bounds: string): Record<string, unknown> {
    return { v: STORED_STATE_VERSION, trigger, bounds, ...state };
}

const PAUSE_REASONS: readonly PauseReason[] = ['user', 'failures'];
const OUTCOMES = ['success', 'failure', 'timeout', 'cancelled'];
const COUNTS = ['runCount', 'occurrences', 'consecutiveFailures'] as const;
const INSTANTS = ['lastScheduledFor', 'coveredUntil', 'openSince', 'catchUpTried'] as const;
const RECORDS = ['lastRun', 'lastSuccess', 'lastFailure'] as const;

class Invalid extends Error {}

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

function fail(reason: string): never {
    throw new Invalid(reason);
}

function instant(value: unknown, key: string): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) fail(`"${key}" must be a time in epoch ms, got ${JSON.stringify(value)}`);
    return value;
}

function count(value: unknown, key: string): number {
    if (!Number.isSafeInteger(value) || (value as number) < 0) fail(`"${key}" must be a whole number of at least 0, got ${JSON.stringify(value)}`);
    return value as number;
}

function record(value: unknown, key: string): RunRecord {
    const ok =
        isObject(value) &&
        typeof value.id === 'string' &&
        typeof value.task === 'string' &&
        typeof value.startedAt === 'string' &&
        typeof value.attempt === 'number' &&
        (value.outcome === undefined || OUTCOMES.includes(value.outcome as string));
    if (!ok) fail(`"${key}" isn't a run record`);
    return value as unknown as RunRecord;
}

function pause(value: unknown): NonNullable<TaskState['paused']> {
    if (!isObject(value) || !PAUSE_REASONS.includes(value.reason as PauseReason)) {
        fail(`"paused" must be { reason: "user" | "failures", at }, got ${JSON.stringify(value)}`);
    }
    return { reason: value.reason as PauseReason, at: instant(value.at, 'paused.at') };
}

function parseState(value: Record<string, unknown>): TaskState {
    const state: TaskState = {
        runCount: count(value.runCount, 'runCount'),
        occurrences: count(value.occurrences, 'occurrences'),
        consecutiveFailures: count(value.consecutiveFailures, 'consecutiveFailures')
    };
    if (value.paused !== undefined) state.paused = pause(value.paused);
    for (const key of INSTANTS) {
        if (value[key] !== undefined) state[key] = instant(value[key], key);
    }
    for (const key of RECORDS) {
        if (value[key] !== undefined) state[key] = record(value[key], key);
    }
    return state;
}

/** Reads a stored entry back (rule 3: the one place stored state is checked). Never throws. */
export function parseStoredTask(value: unknown): ParsedStoredTask {
    if (!isObject(value)) return { kind: 'invalid', reason: `expected an object, got ${JSON.stringify(value)}` };
    const { v } = value;
    if (typeof v === 'number' && Number.isInteger(v) && v > STORED_STATE_VERSION) return { kind: 'newer', version: v };
    if (v !== STORED_STATE_VERSION) return { kind: 'invalid', reason: `unknown version ${JSON.stringify(v)}` };
    if (typeof value.trigger !== 'string' || typeof value.bounds !== 'string') {
        return { kind: 'invalid', reason: '"trigger" and "bounds" must be strings' };
    }
    try {
        return { kind: 'state', trigger: value.trigger, bounds: value.bounds, state: parseState(value) };
    } catch (error) {
        if (error instanceof Invalid) return { kind: 'invalid', reason: error.message };
        throw error;
    }
}
