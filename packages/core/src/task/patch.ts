import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { ScheduleInput } from '../schedule/types.ts';
import type { DurationInput } from '../time/duration.ts';
import type { RetryInput } from './retry.ts';
import type { ActionFn, DependencyCondition, OverlapPolicy, TaskDefinition } from './types.ts';

/**
 * Changes to a task for `update()`. Every key of a task definition except `name`, and except `catchUp` and
 * `catchUpWithin` other than to clear them: they only act at `start()`, so a change could never take effect.
 * - A missing key, or `undefined`, leaves it as it is, so spreading an options object can't remove
 *   things by accident. (`trigger()` options differ on purpose: there `undefined` is a value.)
 * - `null` clears an optional key. So `args` can't be set to a literal `null` here.
 * - `args` is replaced whole, never deep-merged.
 * - Switching between `schedule` and `after` must clear the old kind's keys:
 *   `{ schedule: null, after: 'load', runOnStart: null }` or `{ after: null, when: null, schedule: { every: '5m' } }`.
 *   A task with `catchUp` also needs `catchUp: null` (and `catchUpWithin: null`) to switch to `after`.
 */
export interface TaskPatch {
    readonly action?: ActionFn;
    readonly args?: unknown;
    readonly group?: string | null;
    readonly timeout?: DurationInput | null;
    readonly retry?: RetryInput | null;
    readonly overlap?: OverlapPolicy | null;
    readonly pauseAfterFailures?: number | null;
    readonly schedule?: ScheduleInput | null;
    readonly runOnStart?: boolean | null;
    /** Only `null`, to switch the task to `after`. */
    readonly catchUp?: null;
    /** Only `null`, to switch the task to `after`. */
    readonly catchUpWithin?: null;
    readonly after?: string | readonly string[] | null;
    readonly when?: DependencyCondition | null;
}

const PATCHABLE = [
    'action',
    'args',
    'group',
    'timeout',
    'retry',
    'overlap',
    'pauseAfterFailures',
    'schedule',
    'runOnStart',
    'catchUp',
    'catchUpWithin',
    'after',
    'when'
];
/** Keys that act only at `start()`: a patch may only clear them. */
const CLEAR_ONLY = ['catchUp', 'catchUpWithin'];
/** Keys that belong to one way of triggering a task. */
const SCHEDULE_KEYS = ['schedule', 'runOnStart', 'catchUp', 'catchUpWithin'];
const AFTER_KEYS = ['after', 'when'];

function invalid(message: string, task: string): never {
    throw new TaskSchedulerError(ErrorCode.INVALID_ARGUMENT, message, { task });
}

function show(patch: object): string {
    try {
        return JSON.stringify(patch);
    } catch {
        return `{ ${Object.keys(patch).join(', ')} }`;
    }
}

/**
 * Merges a patch onto a task's definition as it was given (`raw`) and returns the new definition, to be
 * validated by `normalizeTask`. Throws INVALID_ARGUMENT for a malformed patch: not an object, `name`,
 * an unknown key, `action: null`, or a switch of trigger kind that leaves a key of the old kind behind.
 */
export function applyTaskPatch(raw: Readonly<TaskDefinition>, patch: unknown, name: string): TaskDefinition {
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
        invalid(`update() takes a patch object such as { schedule: { every: '5m' } }, got ${JSON.stringify(patch)}`, name);
    }
    const keys = Object.keys(patch);
    if (keys.includes('name')) {
        invalid(`a task's name can't change; remove "${name}" and add a new task instead`, name);
    }
    const unknown = keys.filter(key => !PATCHABLE.includes(key));
    if (unknown.length > 0) {
        invalid(`unknown option ${unknown.map(key => `"${key}"`).join(', ')} in the patch for "${name}"`, name);
    }
    const values = patch as Readonly<Record<string, unknown>>;
    if (values.action === null) {
        invalid('"action" can\'t be cleared; give a new function instead', name);
    }
    const setOnce = CLEAR_ONLY.find(key => values[key] !== undefined && values[key] !== null);
    if (setOnce !== undefined) {
        invalid(
            `"${setOnce}" acts only at start(), so update() can't change it; set it in the definition you add(). ` +
                'A patch may only clear it (null), to switch the task to "after"',
            name
        );
    }

    const merged: Record<string, unknown> = { ...raw };
    for (const key of keys) {
        const value = values[key];
        if (value === null) delete merged[key];
        else if (value !== undefined) merged[key] = value;
    }

    const wasScheduled = raw.schedule !== undefined;
    const isScheduled = merged.schedule !== undefined && merged.after === undefined;
    if (wasScheduled !== isScheduled || (merged.schedule !== undefined && merged.after !== undefined)) {
        const leftover = (wasScheduled ? SCHEDULE_KEYS : AFTER_KEYS).find(key => merged[key] !== undefined);
        if (leftover !== undefined) {
            invalid(
                `the patch switches "${name}" ${wasScheduled ? 'from "schedule" to "after"' : 'from "after" to "schedule"'} ` +
                    `but leaves "${leftover}"; add ${leftover}: null to the patch ${show(patch)}`,
                name
            );
        }
    }
    return merged as unknown as TaskDefinition;
}
