import type { RunError } from './types.ts';

/** What an action produced, before timing and bookkeeping are attached. */
export type ActionOutcome =
    | { readonly ok: true; readonly value: unknown }
    | { readonly ok: false; readonly error: Error; readonly exitCode: number };

function exitCodeOf(error: Error): number {
    const code = (error as { exitCode?: unknown }).exitCode;
    return typeof code === 'number' && Number.isInteger(code) && code !== 0 ? code : 1;
}

/** An action returned: a returned Error counts as a failure, anything else as success. */
export function fromReturn(value: unknown): ActionOutcome {
    if (value instanceof Error) {
        return { ok: false, error: value, exitCode: exitCodeOf(value) };
    }
    return { ok: true, value };
}

/** An action threw (or rejected). Non-Error values are wrapped so there's always a message and stack. */
export function fromThrow(thrown: unknown): ActionOutcome {
    const error = thrown instanceof Error ? thrown : new Error(`Action threw a non-Error value: ${String(thrown)}`);
    return { ok: false, error, exitCode: exitCodeOf(error) };
}

/**
 * Whether an error says it must not be retried: its `retryable` property is exactly `false`. Read
 * defensively, because a getter that throws must not break the run. `cause` isn't inspected.
 */
function notRetryable(error: Error): boolean {
    try {
        return (error as { retryable?: unknown }).retryable === false;
    } catch {
        return false;
    }
}

export function toRunError(error: Error): RunError {
    const code = (error as { code?: unknown }).code;
    return {
        name: error.name,
        message: error.message,
        ...(typeof code === 'string' ? { code } : {}),
        ...(error.stack === undefined ? {} : { stack: error.stack }),
        ...(notRetryable(error) ? { retryable: false as const } : {})
    };
}
