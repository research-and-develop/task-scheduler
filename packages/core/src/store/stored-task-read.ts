import { SCHEDULE_TIMES, type PauseReason, type TaskState } from '../task/task-state.ts';
import type { StoredKeys } from '../task/trigger-key/index.ts';
import { isStoredRun } from './stored-run.ts';
import { RECORD_FIELDS, STORED_STATE_VERSION, type KeptFields, type RecordField } from './stored-task.ts';

/** A stored entry, as far as this version can read it. */
export interface StoredTaskState {
    readonly kind: 'state';
    readonly keys: StoredKeys;
    readonly state: TaskState;
    readonly kept: KeptFields;
    /** Fields that can't be read and what becomes of each, for a report. Usually empty. */
    readonly problems: readonly string[];
    /** A schedule time couldn't be read, so the schedule counts in `state` already started over. */
    readonly scheduleLost: boolean;
}

/** What a stored entry turned out to be. */
export type ParsedStoredTask =
    | StoredTaskState
    /** Written by a newer version of the scheduler: left untouched. */
    | { readonly kind: 'newer'; readonly version: number }
    | { readonly kind: 'invalid'; readonly reason: string };

const PAUSE_REASONS: readonly unknown[] = ['user', 'failures'] satisfies PauseReason[];
const COUNTS = ['runCount', 'occurrences', 'consecutiveFailures'] as const;
/** The latest instant a `Date` can hold; past it, printing the time would throw. */
const MAX_INSTANT = 8.64e15;

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const isInstant = (value: unknown): value is number => typeof value === 'number' && Math.abs(value) <= MAX_INSTANT;
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isVersion = (value: unknown): value is number => isCount(value) && value > 0;

/** A value for a message, cut so a large one doesn't flood the log. */
function show(value: unknown): string {
    const text = JSON.stringify(value) ?? String(value);
    return text.length > 100 ? `${text.slice(0, 100)}…` : text;
}

/**
 * Reads a stored entry (rule 3: the one place stored state is checked). Never throws. A field that can't be read
 * falls back to what is safe, rather than losing the whole entry:
 * - `paused`: the task stays paused, since running it could do harm; the stored value is kept;
 * - a time: the schedule counts start over, as for a changed trigger;
 * - a run record: left out; the stored value is kept;
 * - a count: nothing sensible is left, so the entry is `invalid`.
 *
 * `now` stands in for a pause time that can't be read.
 */
export function parseStoredTask(value: unknown, now: number): ParsedStoredTask {
    if (!isObject(value)) return { kind: 'invalid', reason: `expected an object, got ${show(value)}` };
    const { v, keyVersion, trigger, bounds, ...fields } = value;
    if (isVersion(v) && v > STORED_STATE_VERSION) return { kind: 'newer', version: v };
    if (v !== STORED_STATE_VERSION) return { kind: 'invalid', reason: `unknown version ${show(v)}` };
    if (typeof trigger !== 'string' || typeof bounds !== 'string') {
        return { kind: 'invalid', reason: '"trigger" and "bounds" must be strings' };
    }
    const { runCount, occurrences, consecutiveFailures } = fields;
    if (!isCount(runCount) || !isCount(occurrences) || !isCount(consecutiveFailures)) {
        const key = COUNTS.find(name => !isCount(fields[name])) ?? '';
        return { kind: 'invalid', reason: `"${key}" must be a whole number of at least 0, got ${show(fields[key])}` };
    }

    const state: TaskState = { runCount, occurrences, consecutiveFailures };
    const problems: string[] = [];
    const paused = readPause(fields.paused, now, problems);
    if (paused !== undefined) state.paused = paused.readAs;
    const scheduleLost = !readTimes(fields, state, problems);
    const records = readRecords(fields, state, problems);
    const known = new Set<string>(['paused', ...COUNTS, ...SCHEDULE_TIMES, ...RECORD_FIELDS]);
    const unknown = scheduleLost ? {} : Object.fromEntries(Object.entries(fields).filter(([key]) => !known.has(key)));
    return {
        kind: 'state',
        keys: { ...(isVersion(keyVersion) ? { version: keyVersion } : {}), trigger, bounds },
        state,
        kept: { unknown, records, ...(paused === undefined ? {} : { paused }) },
        problems,
        scheduleLost
    };
}

function readPause(raw: unknown, now: number, problems: string[]): KeptFields['paused'] {
    if (raw === undefined) return undefined;
    const { reason, at } = isObject(raw) ? raw : {};
    if (PAUSE_REASONS.includes(reason) && isInstant(at)) return { raw, readAs: { reason: reason as PauseReason, at } };
    problems.push(`"paused" is ${show(raw)}: the task stays paused`);
    return { raw, readAs: { reason: 'user', at: isInstant(at) ? at : now } };
}

/** Reads the schedule times into `state`. If one can't be read, resets them all with `occurrences`, and returns false. */
function readTimes(fields: Record<string, unknown>, state: TaskState, problems: string[]): boolean {
    const bad = SCHEDULE_TIMES.filter(key => fields[key] !== undefined && !isInstant(fields[key]));
    if (bad.length > 0) {
        problems.push(...bad.map(key => `"${key}" is ${show(fields[key])}, not a time in epoch ms: its schedule counts start over`));
        state.occurrences = 0;
        return false;
    }
    for (const key of SCHEDULE_TIMES) {
        const time = fields[key];
        if (isInstant(time)) state[key] = time;
    }
    return true;
}

/** Reads the run records into `state`, and returns the ones that can't be read. */
function readRecords(fields: Record<string, unknown>, state: TaskState, problems: string[]): KeptFields['records'] {
    const unreadable: Partial<Record<RecordField, unknown>> = {};
    for (const key of RECORD_FIELDS) {
        const value = fields[key];
        if (value === undefined) continue;
        if (isStoredRun(value)) {
            state[key] = value;
        } else {
            unreadable[key] = value;
            problems.push(`"${key}" isn't a run record: left out until the next one`);
        }
    }
    return unreadable;
}
