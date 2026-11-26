import { describe, expect, it } from 'vitest';
import { ErrorCode, TaskSchedulerError } from '../../src/errors.ts';
import { parseDuration } from '../../src/time/duration.ts';

describe('parseDuration', () => {
    it.each([
        [5000, 5000],
        ['5000', 5000],
        ['  250 ', 250],
        ['500ms', 500],
        ['30s', 30_000],
        ['5m', 300_000],
        ['1h30m', 5_400_000],
        ['1h 30m 15s', 5_415_000],
        ['2d', 172_800_000],
        ['1w', 604_800_000],
        ['1.5s', 1500],
        ['0', 0],
        ['5M', 300_000]
    ])('reads %j as %i ms', (input, expected) => {
        expect(parseDuration(input)).toBe(expected);
    });

    it.each([[-1], [NaN], [Infinity], ['abc'], ['5 minutes'], [''], ['5x'], ['-5s']])('rejects %j', input => {
        expect(() => parseDuration(input as number | string, 'every')).toThrow(TaskSchedulerError);
    });

    it('names the input and uses INVALID_DURATION', () => {
        try {
            parseDuration('soon', 'timeout');
            expect.unreachable();
        } catch (error) {
            expect(error).toMatchObject({ code: ErrorCode.INVALID_DURATION });
            expect((error as Error).message).toMatch(/^timeout: /);
        }
    });

    it('rejects non-string, non-number input', () => {
        expect(() => parseDuration({} as never)).toThrow(/expected a number of milliseconds or a string/);
    });
});
