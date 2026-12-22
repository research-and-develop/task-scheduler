import type { TaskState } from '../task/task-state.ts';
import type { StoredKeys } from '../task/trigger-key/index.ts';
import { toStoredRun } from './stored-run.ts';

/**
 * The stored form of one task's state: `{ v, keyVersion, trigger, bounds, ...TaskState }`. `trigger` and
 * `bounds` are the keys from `task/trigger-key/`, so a restart can tell whether the code changed the task's
 * trigger. Internal: only deleting a whole entry is promised to users.
 *
 * What a later version may change, so that data survives upgrades, downgrades and rolling deploys:
 * - without a new `v`: add an optional field, a run outcome or a pause reason. This version keeps what it
 *   doesn't know (see `KeptFields`) and writes it back.
 * - with a new `v`: anything else, such as a field whose meaning or type changes, or a new required field. An
 *   older version then leaves the entry alone, and the task starts fresh there.
 * - the format of the keys has its own `keyVersion`.
 */
export const STORED_STATE_VERSION = 1;

/** The run records in an entry. */
export const RECORD_FIELDS = ['lastRun', 'lastSuccess', 'lastFailure'] as const;
export type RecordField = (typeof RECORD_FIELDS)[number];

/** What an entry holds that this version can't use, to be written back with the next save. */
export interface KeptFields {
    /** Fields this version doesn't know. Dropped once the trigger changes: they may describe the old schedule. */
    readonly unknown: Readonly<Record<string, unknown>>;
    /** The stored `paused` and what it was read as: written back while the task is still paused as read. */
    readonly paused?: { readonly raw: unknown; readonly readAs: NonNullable<TaskState['paused']> };
    /** Run records that couldn't be read: written back until a new run replaces them. */
    readonly records: Readonly<Partial<Record<RecordField, unknown>>>;
}

export const NOTHING_KEPT: KeptFields = { unknown: {}, records: {} };

/**
 * The JSON-safe value to store for a task. The fields always come in the same order, so equal states give equal
 * JSON, and `undefined` ones are left out by it.
 */
export function toStoredState(state: TaskState, keys: StoredKeys, kept: KeptFields = NOTHING_KEPT): Record<string, unknown> {
    const record = (field: RecordField) => {
        const run = state[field];
        return run === undefined ? kept.records[field] : toStoredRun(run);
    };
    const { paused } = state;
    const asRead = paused !== undefined && paused.reason === kept.paused?.readAs.reason && paused.at === kept.paused.readAs.at;
    const fields = {
        paused: asRead ? kept.paused?.raw : paused,
        runCount: state.runCount,
        occurrences: state.occurrences,
        consecutiveFailures: state.consecutiveFailures,
        lastScheduledFor: state.lastScheduledFor,
        coveredUntil: state.coveredUntil,
        openSince: state.openSince,
        catchUpTried: state.catchUpTried,
        lastRun: record('lastRun'),
        lastSuccess: record('lastSuccess'),
        lastFailure: record('lastFailure')
    } satisfies Record<keyof TaskState, unknown>;
    return { v: STORED_STATE_VERSION, keyVersion: keys.version, trigger: keys.trigger, bounds: keys.bounds, ...fields, ...kept.unknown };
}
