import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import { parseSchedule } from '../schedule/parse.ts';
import { parseDuration } from '../time/duration.ts';
import { parseCatchUp } from './catch-up-options.ts';
import { taskName } from './define.ts';
import { parseRetry, type RetryPolicy } from './retry.ts';
import type { DependencyCondition, NormalizedTask, OverlapPolicy, TaskDefinition, TaskTrigger } from './types.ts';

export const TASK_NAME_PATTERN = /^[A-Za-z0-9_.:-]{1,80}$/;

const KNOWN_KEYS = new Set([
    'name',
    'action',
    'args',
    'group',
    'timeout',
    'retry',
    'overlap',
    'schedule',
    'runOnStart',
    'after',
    'when',
    'pauseAfterFailures',
    'catchUp',
    'catchUpWithin'
]);
const OVERLAP_POLICIES: readonly OverlapPolicy[] = ['skip', 'queue', 'allow'];
const CONDITIONS: readonly DependencyCondition[] = ['succeeded', 'failed', 'finished'];
/** The most failures in a row `pauseAfterFailures` can wait for. */
export const MAX_PAUSE_AFTER_FAILURES = 1000;

/** Options from the previous API, with what replaced them. */
const RENAMED_KEYS: Readonly<Record<string, string>> = {
    runAt: 'schedule',
    immediate: 'runOnStart',
    dependsOn: 'after',
    actionArgs: 'args',
    timeoutMs: 'timeout'
};

function invalid(message: string, task?: string): never {
    throw new TaskSchedulerError(ErrorCode.INVALID_TASK, message, task === undefined ? {} : { task });
}

/**
 * Validates a task definition and returns a frozen, normalized copy.
 * Throws TaskSchedulerError (INVALID_TASK) or ScheduleError naming the problem.
 */
export function normalizeTask(definition: TaskDefinition): NormalizedTask {
    if (typeof definition !== 'object' || definition === null || Array.isArray(definition)) {
        invalid(`a task must be an object, got ${JSON.stringify(definition)}`);
    }

    const { name } = definition;
    if (typeof name !== 'string' || !TASK_NAME_PATTERN.test(name)) {
        invalid(`task name must be 1-80 characters of letters, digits, "_", ".", ":" or "-", got ${JSON.stringify(name)}`);
    }

    for (const key of Object.keys(definition)) {
        if (KNOWN_KEYS.has(key)) continue;
        const renamed = RENAMED_KEYS[key];
        invalid(
            renamed === undefined ? `unknown option "${key}"` : `option "${key}" was renamed to "${renamed}"`,
            name
        );
    }

    if (typeof definition.action !== 'function') {
        invalid('"action" must be a function', name);
    }
    if (definition.group !== undefined && typeof definition.group !== 'string') {
        invalid('"group" must be a string', name);
    }

    let timeoutMs: number | undefined;
    if (definition.timeout !== undefined) {
        try {
            timeoutMs = parseDuration(definition.timeout, 'timeout');
        } catch (error) {
            invalid((error as Error).message, name);
        }
        if (timeoutMs < 1) {
            invalid('"timeout" must be at least 1 millisecond', name);
        }
    }

    const hasSchedule = definition.schedule !== undefined;
    const hasAfter = definition.after !== undefined;
    let trigger: TaskTrigger;
    if (hasSchedule === hasAfter) {
        invalid(
            hasSchedule
                ? 'give either "schedule" or "after", not both'
                : 'give a "schedule" to run on, or "after" to run when another task finishes',
            name
        );
    }
    if (hasSchedule) {
        if (definition.runOnStart !== undefined && typeof definition.runOnStart !== 'boolean') {
            invalid('"runOnStart" must be true or false', name);
        }
        trigger = Object.freeze({
            kind: 'schedule',
            schedule: parseSchedule(definition.schedule as NonNullable<typeof definition.schedule>),
            runOnStart: definition.runOnStart === true
        });
    } else {
        if (definition.runOnStart !== undefined) {
            invalid('"runOnStart" only applies to tasks with a "schedule"; a task with "after" runs when its parent finishes', name);
        }
        trigger = parseAfter(definition.after, definition.when, name);
    }
    if (hasSchedule && definition.when !== undefined) {
        invalid('"when" only applies to tasks with "after"', name);
    }
    const { pauseAfterFailures } = definition;
    if (
        pauseAfterFailures !== undefined &&
        (!Number.isInteger(pauseAfterFailures) || pauseAfterFailures < 1 || pauseAfterFailures > MAX_PAUSE_AFTER_FAILURES)
    ) {
        invalid(`"pauseAfterFailures" must be a whole number from 1 to ${MAX_PAUSE_AFTER_FAILURES}, got ${JSON.stringify(pauseAfterFailures)}`, name);
    }

    if (definition.overlap !== undefined && !OVERLAP_POLICIES.includes(definition.overlap)) {
        invalid(`"overlap" must be one of ${OVERLAP_POLICIES.map(p => `"${p}"`).join(', ')}, got ${JSON.stringify(definition.overlap)}`, name);
    }
    const retry: RetryPolicy | undefined = definition.retry === undefined ? undefined : parseRetry(definition.retry, name);
    const catchUp = parseCatchUp(definition.catchUp, definition.catchUpWithin, hasSchedule, name);

    const task: NormalizedTask = {
        name,
        action: definition.action,
        args: definition.args,
        trigger,
        overlap: definition.overlap ?? 'skip',
        ...(definition.group === undefined ? {} : { group: definition.group }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(retry === undefined ? {} : { retry }),
        ...(pauseAfterFailures === undefined ? {} : { pauseAfterFailures }),
        ...catchUp
    };
    return Object.freeze(task);
}

/** `after: 'a'` or `after: ['a', 'b']`: names of other tasks, at least one, no repeats; `when` defaults to `succeeded`. */
function parseAfter(after: unknown, when: unknown, name: string): TaskTrigger {
    if (when !== undefined && !CONDITIONS.includes(when as DependencyCondition)) {
        invalid(`"when" must be one of ${CONDITIONS.map(c => `"${c}"`).join(', ')}, got ${JSON.stringify(when)}`, name);
    }
    const fanIn = Array.isArray(after);
    // A parent is a name or a ref (any object with a string `name`).
    const parents: unknown[] = (fanIn ? [...after] : [after]).map(taskName);
    if (parents.length === 0) {
        invalid('"after" must name at least one task', name);
    }
    for (const parent of parents) {
        if (typeof parent !== 'string' || !TASK_NAME_PATTERN.test(parent)) {
            invalid(`"after" must name other tasks, got ${JSON.stringify(parent)}`, name);
        }
        if (parent === name) {
            invalid('a task can\'t run after itself', name);
        }
    }
    if (new Set(parents).size !== parents.length) {
        invalid(`"after" lists a task twice: ${JSON.stringify(after)}`, name);
    }
    return Object.freeze({
        kind: 'after',
        parents: Object.freeze(parents as string[]),
        when: (when as DependencyCondition | undefined) ?? 'succeeded',
        fanIn
    });
}
