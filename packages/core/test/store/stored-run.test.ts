import { describe, expect, it } from 'vitest';
import type { RunRecord } from '../../src/run/types.ts';
import { isStoredRun, MAX_MESSAGE, MAX_STACK, toStoredRun } from '../../src/store/stored-run.ts';

const failed = (message: string, stack?: string): RunRecord => ({
    id: 'r1',
    task: 't',
    trigger: 'manual',
    attempt: 1,
    scheduledFor: 'x',
    startedAt: 'x',
    outcome: 'failure',
    error: { name: 'Error', message, code: 'E', ...(stack === undefined ? {} : { stack }) }
});

describe('toStoredRun', () => {
    it('returns the same record when there is nothing to cut', () => {
        const run = failed('m'.repeat(MAX_MESSAGE), 's'.repeat(MAX_STACK));
        expect(toStoredRun(run)).toBe(run);
        const { error: _error, ...ok } = run;
        expect(toStoredRun(ok)).toBe(ok);
    });

    it('cuts a long message and stack to their limits, leaving the original alone', () => {
        const run = failed('m'.repeat(MAX_MESSAGE + 1), 's'.repeat(1_000_000));
        const { error, ...rest } = toStoredRun(run);
        expect(rest).toEqual({ ...run, error: undefined });
        expect(error).toEqual({ name: 'Error', code: 'E', message: `${'m'.repeat(MAX_MESSAGE - 1)}…`, stack: `${'s'.repeat(MAX_STACK - 1)}…` });
        expect(run.error?.stack).toHaveLength(1_000_000);
    });

    it('never cuts a surrogate pair in half, and cutting again changes nothing', () => {
        for (const text of ['😀'.repeat(MAX_MESSAGE), `a${'😀'.repeat(MAX_MESSAGE)}`]) {
            const once = toStoredRun(failed(text));
            // encodeURIComponent throws on half a surrogate pair
            expect(() => encodeURIComponent(once.error?.message ?? '')).not.toThrow();
            expect(once.error?.message.length).toBeGreaterThanOrEqual(MAX_MESSAGE - 1);
            expect(once.error?.message.length).toBeLessThanOrEqual(MAX_MESSAGE);
            expect(toStoredRun(once)).toBe(once);
        }
    });
});

describe('isStoredRun', () => {
    it('needs only id, task and startedAt', () => {
        expect(isStoredRun({ id: 'a', task: 't', startedAt: 'x', outcome: 'from the future' })).toBe(true);
        for (const value of [undefined, null, 'x', [], { task: 't', startedAt: 'x' }, { id: 1, task: 't', startedAt: 'x' }, { id: 'a', task: 't' }]) {
            expect(isStoredRun(value)).toBe(false);
        }
    });
});
