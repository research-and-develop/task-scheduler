import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import { parseSchedule } from '../schedule/parse.ts';
import { parseDuration } from '../time/duration.ts';
import type { NormalizedTask, TaskDefinition, TaskTrigger } from './types.ts';

export const TASK_NAME_PATTERN = /^[A-Za-z0-9_.:-]{1,80}$/;

const KNOWN_KEYS = new Set(['name', 'action', 'args', 'group', 'timeout', 'schedule', 'runOnStart', 'after']);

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
        if (typeof definition.after !== 'string' || !TASK_NAME_PATTERN.test(definition.after)) {
            invalid(`"after" must be the name of another task, got ${JSON.stringify(definition.after)}`, name);
        }
        if (definition.runOnStart !== undefined) {
            invalid('"runOnStart" only applies to tasks with a "schedule"; a task with "after" runs when its parent finishes', name);
        }
        if (definition.after === name) {
            invalid('a task can\'t run after itself', name);
        }
        trigger = Object.freeze({ kind: 'after', parent: definition.after });
    }

    const task: NormalizedTask = {
        name,
        action: definition.action,
        args: definition.args,
        trigger,
        ...(definition.group === undefined ? {} : { group: definition.group }),
        ...(timeoutMs === undefined ? {} : { timeoutMs })
    };
    return Object.freeze(task);
}
