import { describe, expect, it } from 'vitest';
import { ScheduleError } from '../../src/errors.ts';
import { parseTimeOfDay, parseWindow } from '../../src/schedule/time-of-day.ts';

describe('parseTimeOfDay', () => {
    it.each([
        ['00:00', 0],
        ['9:05', 9 * 3600 + 5 * 60],
        ['23:59:59', 86_399],
        [' 14:30 ', 14 * 3600 + 30 * 60]
    ])('reads %j', (text, seconds) => {
        expect(parseTimeOfDay(text, 'p')).toBe(seconds);
    });

    it.each([['24:00'], ['12:60'], ['12:00:60'], ['1230'], ['noon'], ['']])('rejects %j', text => {
        expect(() => parseTimeOfDay(text, 'p')).toThrow(ScheduleError);
    });
});

describe('parseWindow', () => {
    it('reads inclusive bounds', () => {
        expect(parseWindow('10:00-12:00', 'p')).toEqual({ startSec: 36_000, endSec: 43_200 });
        expect(parseWindow('10:30 - 10:30', 'p')).toEqual({ startSec: 37_800, endSec: 37_800 });
    });

    it('reads a window that crosses midnight: the end comes before the start', () => {
        expect(parseWindow('22:00-02:00', 'p')).toEqual({ startSec: 79_200, endSec: 7200 });
        expect(parseWindow('22:00-00:00', 'p')).toEqual({ startSec: 79_200, endSec: 0 });
    });

    it('rejects malformed windows', () => {
        expect(() => parseWindow('invalid-format', 'p')).toThrow(ScheduleError);
        expect(() => parseWindow('10:00', 'p')).toThrow(/is not a window/);
        expect(() => parseWindow('22:00-24:00', 'p')).toThrow(/"24:00" is not a time/);
        expect(() => parseWindow(undefined as never, 'p')).toThrow(ScheduleError);
    });
});
