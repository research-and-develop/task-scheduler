import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { MAX_ATTEMPTS, parseRetry, retryDelayMs, type RetryPolicy } from '../../src/task/retry.ts';

describe('parseRetry', () => {
    it('fills in defaults', () => {
        expect(parseRetry({ attempts: 3 }, 'job')).toEqual({
            attempts: 3,
            delayMs: 1000,
            backoff: 'exponential',
            maxDelayMs: 3_600_000,
            jitter: false
        });
    });

    it('reads every option', () => {
        expect(parseRetry({ attempts: 5, delay: '30s', backoff: 'fixed', maxDelay: '2m', jitter: true }, 'job')).toEqual({
            attempts: 5,
            delayMs: 30_000,
            backoff: 'fixed',
            maxDelayMs: 120_000,
            jitter: true
        });
    });

    it.each<[unknown, RegExp]>([
        [3, /must be an object/],
        [{}, /attempts must be a whole number from 1 to 100/],
        [{ attempts: 0 }, /attempts must be/],
        [{ attempts: MAX_ATTEMPTS + 1 }, /attempts must be/],
        [{ attempts: 2.5 }, /attempts must be/],
        [{ attempts: 2, backoff: 'linear' }, /backoff must be "fixed" or "exponential"/],
        [{ attempts: 2, jitter: 'yes' }, /jitter must be true or false/],
        [{ attempts: 2, delay: 'soon' }, /retry\.delay/],
        [{ attempts: 2, delay: '10m', maxDelay: '1m' }, /maxDelay \(60000 ms\) must not be shorter than delay/],
        [{ attempts: 2, tries: 3 }, /unknown option "tries"/]
    ])('rejects %j', (input, message) => {
        expect(() => parseRetry(input, 'job')).toThrow(message);
        expect(() => parseRetry(input, 'job')).toThrow(expect.objectContaining({ code: ErrorCode.INVALID_TASK, task: 'job' }));
    });
});

describe('retryDelayMs', () => {
    const policy = (overrides: Partial<RetryPolicy> = {}): RetryPolicy => ({
        attempts: 10,
        delayMs: 1000,
        backoff: 'exponential',
        maxDelayMs: 10_000,
        jitter: false,
        ...overrides
    });
    const zero = () => 0;

    it('doubles after each failure up to maxDelay', () => {
        expect([1, 2, 3, 4, 5, 6].map(attempt => retryDelayMs(policy(), attempt, zero))).toEqual([
            1000, 2000, 4000, 8000, 10_000, 10_000
        ]);
    });

    it('keeps a fixed delay', () => {
        expect([1, 5].map(attempt => retryDelayMs(policy({ backoff: 'fixed' }), attempt, zero))).toEqual([1000, 1000]);
    });

    it('stays finite for huge attempt numbers', () => {
        expect(retryDelayMs(policy(), 2000, zero)).toBe(10_000);
    });

    it('with jitter, picks between half the delay and the full delay', () => {
        const jittered = policy({ jitter: true });
        expect(retryDelayMs(jittered, 2, () => 0)).toBe(1000);
        expect(retryDelayMs(jittered, 2, () => 0.999999)).toBe(2000);
    });
});
