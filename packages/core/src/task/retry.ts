import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import { parseDuration, type DurationInput } from '../time/duration.ts';
import { randomInt, type Random } from '../time/random.ts';

/** How a task retries runs that fail or time out. */
export interface RetryInput {
    /** Total tries including the first, 1-100. `attempts: 3` means up to 2 retries. */
    attempts: number;
    /** Wait before the first retry. Default `'1s'`. */
    delay?: DurationInput;
    /** `'exponential'` (default) doubles the wait after each failure; `'fixed'` keeps it the same. */
    backoff?: 'fixed' | 'exponential';
    /** Upper bound for the wait. Default `'1h'`. */
    maxDelay?: DurationInput;
    /** Wait a random time between half the delay and the full delay, so retries don't line up. Default false. */
    jitter?: boolean;
}

export interface RetryPolicy {
    readonly attempts: number;
    readonly delayMs: number;
    readonly backoff: 'fixed' | 'exponential';
    readonly maxDelayMs: number;
    readonly jitter: boolean;
}

export const MAX_ATTEMPTS = 100;

const KEYS = new Set(['attempts', 'delay', 'backoff', 'maxDelay', 'jitter']);

/** Validates a task's `retry` option. Throws `TaskSchedulerError` (INVALID_TASK) naming the problem. */
export function parseRetry(input: unknown, task: string): RetryPolicy {
    const invalid = (message: string): never => {
        throw new TaskSchedulerError(ErrorCode.INVALID_TASK, `"retry" ${message}`, { task });
    };
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
        return invalid(`must be an object like { attempts: 3, delay: '10s' }, got ${JSON.stringify(input)}`);
    }
    const raw = input as Record<string, unknown>;
    const unknown = Object.keys(raw).filter(key => !KEYS.has(key));
    if (unknown.length > 0) {
        invalid(`has unknown option ${unknown.map(key => `"${key}"`).join(', ')}`);
    }
    const { attempts, backoff = 'exponential', jitter = false } = raw;
    if (typeof attempts !== 'number' || !Number.isInteger(attempts) || attempts < 1 || attempts > MAX_ATTEMPTS) {
        invalid(`attempts must be a whole number from 1 to ${MAX_ATTEMPTS} (tries including the first), got ${JSON.stringify(attempts)}`);
    }
    if (backoff !== 'fixed' && backoff !== 'exponential') {
        invalid(`backoff must be "fixed" or "exponential", got ${JSON.stringify(backoff)}`);
    }
    if (typeof jitter !== 'boolean') {
        invalid('jitter must be true or false');
    }
    const duration = (value: unknown, name: string, fallback: string): number => {
        try {
            return parseDuration((value ?? fallback) as DurationInput, `retry.${name}`);
        } catch (error) {
            throw new TaskSchedulerError(ErrorCode.INVALID_TASK, (error as Error).message, { task, cause: error });
        }
    };
    const delayMs = duration(raw.delay, 'delay', '1s');
    const maxDelayMs = duration(raw.maxDelay, 'maxDelay', '1h');
    if (maxDelayMs < delayMs) {
        invalid(`maxDelay (${maxDelayMs} ms) must not be shorter than delay (${delayMs} ms)`);
    }
    return Object.freeze({
        attempts: attempts as number,
        delayMs,
        backoff: backoff as RetryPolicy['backoff'],
        maxDelayMs,
        jitter: jitter as boolean
    });
}

/** How long to wait after attempt number `failedAttempt` (1-based) before trying again. */
export function retryDelayMs(policy: RetryPolicy, failedAttempt: number, random: Random): number {
    const base = policy.backoff === 'fixed' ? policy.delayMs : policy.delayMs * 2 ** (failedAttempt - 1);
    const capped = Math.round(Math.min(base, policy.maxDelayMs));
    return policy.jitter ? randomInt(random, Math.ceil(capped / 2), capped) : capped;
}
