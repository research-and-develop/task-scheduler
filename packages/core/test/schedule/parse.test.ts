import { describe, expect, it } from 'vitest';
import { ErrorCode, ScheduleError } from '../../src/errors.ts';
import { ALL_DAYS } from '../../src/schedule/fields.ts';
import { parseSchedule } from '../../src/schedule/parse.ts';
import type { ScheduleInput } from '../../src/schedule/types.ts';

const all = (n: number) => Array.from({ length: n }, (_, i) => i);
const from1 = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

describe('parseSchedule', () => {
    it('reads one-off times from a Date, ISO string or epoch ms', () => {
        const at = Date.UTC(2026, 0, 1, 9);
        expect(parseSchedule({ at: new Date(at) })).toEqual({ kind: 'once', at });
        expect(parseSchedule({ at: '2026-01-01T09:00:00Z' })).toEqual({ kind: 'once', at });
        expect(parseSchedule({ at })).toEqual({ kind: 'once', at });
    });

    it('reads intervals from numbers and strings, including env-style numeric strings', () => {
        expect(parseSchedule({ every: 5000 })).toEqual({ kind: 'interval', everyMs: 5000 });
        expect(parseSchedule({ every: '1800000' })).toEqual({ kind: 'interval', everyMs: 1_800_000 });
        expect(parseSchedule({ every: '5m' })).toEqual({ kind: 'interval', everyMs: 300_000 });
    });

    it('reads time windows', () => {
        expect(parseSchedule({ between: '09:00-11:00', days: 'Mon,Wed' })).toEqual({
            kind: 'window',
            startSec: 9 * 3600,
            endSec: 11 * 3600,
            daysOfWeek: [1, 3]
        });
        expect(parseSchedule({ between: '09:00-11:00' })).toMatchObject({ daysOfWeek: ALL_DAYS });
    });

    describe('cron-like defaults', () => {
        it('defaults fields finer than the finest given to 0', () => {
            expect(parseSchedule({ hours: 9 })).toEqual({
                kind: 'cron',
                hours: [9],
                minutes: [0],
                seconds: [0],
                daysOfMonth: from1(31),
                months: from1(12),
                daysOfWeek: ALL_DAYS
            });
            expect(parseSchedule({ days: 'Mon' })).toMatchObject({ hours: [0], minutes: [0], seconds: [0] });
        });

        it('defaults fields coarser than the finest given to every value', () => {
            expect(parseSchedule({ minutes: '*/15' })).toEqual({
                kind: 'cron',
                hours: all(24),
                minutes: [0, 15, 30, 45],
                seconds: [0],
                daysOfMonth: from1(31),
                months: from1(12),
                daysOfWeek: ALL_DAYS
            });
            expect(parseSchedule({ seconds: '*' })).toMatchObject({ hours: all(24), minutes: all(60), seconds: all(60) });
        });

        it('treats day of month and month like the other fields', () => {
            expect(parseSchedule({ daysOfMonth: 15 })).toMatchObject({ hours: [0], minutes: [0], seconds: [0], daysOfMonth: [15], months: from1(12) });
            // Only months given: the 1st of the month at midnight
            expect(parseSchedule({ months: 'Jan' })).toMatchObject({ daysOfMonth: [1], months: [1], hours: [0] });
            // With days of the week given, every matching day of the month
            expect(parseSchedule({ months: 'Jan', days: 'Mon' })).toMatchObject({ daysOfMonth: from1(31), daysOfWeek: [1] });
            expect(parseSchedule({ daysOfMonth: '1-7', days: 'Mon', hours: 9 })).toMatchObject({ daysOfMonth: from1(7), daysOfWeek: [1] });
            expect(parseSchedule({ daysOfMonth: 29, months: 2 })).toMatchObject({ daysOfMonth: [29], months: [2] });
        });

        it('keeps explicit wildcards', () => {
            expect(parseSchedule({ days: '*', hours: '*', minutes: '*', seconds: '*' })).toMatchObject({
                hours: all(24),
                minutes: all(60),
                seconds: all(60)
            });
        });
    });

    it('accepts a canonical schedule and validates it again', () => {
        const canonical = parseSchedule({ hours: '9,17', days: 'weekdays' });
        expect(parseSchedule(canonical)).toEqual(canonical);
        const cron = { kind: 'cron', seconds: [0], minutes: [0], hours: [9], daysOfMonth: [-1, 1], months: [1], daysOfWeek: [1, 2, 3, 4, 5] } as const;
        expect(parseSchedule(cron)).toEqual(cron);
        expect(() => parseSchedule({ ...cron, hours: [99] })).toThrow(/schedule\.hours/);
        expect(() => parseSchedule({ ...cron, months: [13] })).toThrow(/schedule\.months/);
        expect(() => parseSchedule({ ...cron, daysOfMonth: [31], months: [2] })).toThrow(/never occurs/);
        // 1 January on a Monday: 2035, then 2046. Too rare to find within the search horizon.
        expect(() => parseSchedule({ ...cron, daysOfMonth: [1], daysOfWeek: [1] })).toThrow(/once every 11 years/);
        // An end before the start is an overnight window.
        const overnight = { kind: 'window', startSec: 79_200, endSec: 7200, daysOfWeek: [5] } as const;
        expect(parseSchedule(overnight)).toEqual(overnight);
        expect(() => parseSchedule({ ...overnight, endSec: 86_400 })).toThrow(/schedule\.endSec/);
        expect(() => parseSchedule({ kind: 'interval', everyMs: 0 })).toThrow(/at least 1 millisecond/);
        expect(() => parseSchedule({ kind: 'mystery' } as never)).toThrow(/unknown schedule kind/);
    });

    it('returns deeply frozen schedules', () => {
        const schedule = parseSchedule({ hours: '9,17' });
        expect(Object.isFrozen(schedule)).toBe(true);
        expect(schedule.kind === 'cron' && Object.isFrozen(schedule.hours)).toBe(true);
    });

    it.each<[unknown, RegExp]>([
        [{}, /is empty/],
        [null, /expected an object/],
        ['5m', /expected an object/],
        [{ every: '5m', hours: 3 }, /an interval schedule takes only "every", "from", "until", "times"; remove "hours"/],
        [{ at: '2026-01-01', every: 5 }, /one-off schedule/],
        [{ between: '09:00-10:00', hours: 3 }, /time-window schedule/],
        [{ interval: 5000 }, /remove "interval"/],
        [{ timeBetween: '09:00-10:00' }, /remove "timeBetween"/],
        [{ every: 0 }, /at least 1 millisecond/],
        [{ every: 'soon' }, /schedule\.every/],
        [{ at: 'not a date' }, /schedule\.at/],
        [{ hours: 'x' }, /schedule\.hours/],
        [{ minutes: 75 }, /schedule\.minutes/],
        [{ days: 'Funday', hours: 9 }, /schedule\.days/],
        [{ daysOfMonth: 0 }, /schedule\.daysOfMonth/],
        [{ daysOfMonth: 32 }, /schedule\.daysOfMonth/],
        [{ months: 'Smarch' }, /unknown month "Smarch"/],
        [{ months: 13 }, /schedule\.months/],
        [{ daysOfMonth: '30,31', months: 'Feb' }, /day 30,31 never occurs in month 2/],
        [{ daysOfMonth: 29, months: 2, days: 'Mon' }, /once every 28 years/],
        [{ cron: '0 9 * * Mon', hours: 3 }, /cron schedule takes only "cron"/]
    ])('rejects %j', (input, message) => {
        expect(() => parseSchedule(input as ScheduleInput)).toThrow(ScheduleError);
        expect(() => parseSchedule(input as ScheduleInput)).toThrow(message);
    });

    it('reports the path of the bad field', () => {
        try {
            parseSchedule({ hours: '25' }, 'tasks[0].schedule');
            expect.unreachable();
        } catch (error) {
            expect(error).toMatchObject({ code: ErrorCode.INVALID_SCHEDULE, path: 'tasks[0].schedule.hours' });
        }
    });
});
