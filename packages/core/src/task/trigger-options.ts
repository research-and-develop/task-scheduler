import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { NormalizedTask } from './types.ts';

/**
 * Overrides for one manual run (`trigger(name, options)`). Each applies to that run and its retries.
 * A key that is present overrides, even with the value `undefined`; a missing key doesn't.
 * (`update()` differs on purpose: there `undefined` means "leave it as it is".)
 */
export interface TriggerOptions {
    /** Replaces `ctx.args` for this run. */
    readonly args?: unknown;
    /** Sets `ctx.input`, for example to replay a dependent task by hand. Not for tasks with a `schedule`. */
    readonly input?: unknown;
}

/** Parsed `TriggerOptions`: each override wrapped, so an override to `undefined` stays distinct from none. */
export interface TriggerOverrides {
    readonly args?: { readonly value: unknown };
    readonly input?: { readonly value: unknown };
}

const KEYS = ['args', 'input'];

function invalid(message: string, task: string): never {
    throw new TaskSchedulerError(ErrorCode.INVALID_ARGUMENT, message, { task });
}

/** Reads `trigger()` options. Throws INVALID_ARGUMENT for a non-object, an unknown key, or `input` on a scheduled task. */
export function parseTriggerOptions(options: unknown, task: NormalizedTask): TriggerOverrides {
    if (options === undefined) return {};
    if (typeof options !== 'object' || options === null || Array.isArray(options)) {
        invalid(`trigger options must be an object like { args, input }, got ${JSON.stringify(options)}`, task.name);
    }
    const unknown = Object.keys(options).filter(key => !KEYS.includes(key));
    if (unknown.length > 0) {
        invalid(`unknown trigger option ${unknown.map(key => `"${key}"`).join(', ')}; use "args" or "input"`, task.name);
    }
    const has = (key: string) => Object.hasOwn(options, key);
    if (has('input') && task.trigger.kind === 'schedule') {
        invalid(`"input" only applies to tasks with "after"; "${task.name}" runs on a schedule, so its ctx.input is always undefined`, task.name);
    }
    const values = options as TriggerOptions;
    return {
        ...(has('args') ? { args: { value: values.args } } : {}),
        ...(has('input') ? { input: { value: values.input } } : {})
    };
}
