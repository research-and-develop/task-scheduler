import { describe, expect, it } from 'vitest';
import { ErrorCode, ScheduleError } from '../../src/errors.ts';
import { ALL_DAYS } from '../../src/schedule/fields.ts';
import { parseSchedule } from '../../src/schedule/parse.ts';
import type { ScheduleInput } from '../../src/schedule/types.ts';

const all = (n: number) => Array.from({ length: n }, (_, i) => i);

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
                daysOfWeek: ALL_DAYS
            });
            expect(parseSchedule({ seconds: '*' })).toMatchObject({ hours: all(24), minutes: all(60), seconds: all(60) });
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
        expect(() => parseSchedule({ kind: 'cron', seconds: [0], minutes: [0], hours: [99], daysOfWeek: [1] })).toThrow(
            /schedule\.hours/
        );
        expect(() => parseSchedule({ kind: 'window', startSec: 10, endSec: 5, daysOfWeek: [1] })).toThrow(/endSec/);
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
        [{ every: '5m', hours: 3 }, /interval schedule takes only "every"; remove "hours"/],
        [{ at: '2026-01-01', every: 5 }, /one-off schedule/],
        [{ between: '09:00-10:00', hours: 3 }, /time-window schedule/],
        [{ interval: 5000 }, /remove "interval"/],
        [{ timeBetween: '09:00-10:00' }, /remove "timeBetween"/],
        [{ every: 0 }, /at least 1 millisecond/],
        [{ every: 'soon' }, /schedule\.every/],
        [{ at: 'not a date' }, /schedule\.at/],
        [{ hours: 'x' }, /schedule\.hours/],
        [{ minutes: 75 }, /schedule\.minutes/],
        [{ days: 'Funday', hours: 9 }, /schedule\.days/]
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
