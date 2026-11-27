import { describe, expect, it } from 'vitest';
import { nextCron } from '../../src/schedule/next-cron.ts';
import { parseSchedule } from '../../src/schedule/parse.ts';
import type { Schedule, ScheduleInput } from '../../src/schedule/types.ts';
import { local, wall } from '../helpers/local.ts';

type Cron = Extract<Schedule, { kind: 'cron' }>;
const cron = (input: ScheduleInput) => parseSchedule(input) as Cron;
const next = (input: ScheduleInput, after: number) => wall(nextCron(cron(input), { after }));

// Monday 2023-11-20 10:30:15.500, as in the original suite
const NOW = local(2023, 11, 20, 10, 30, 15) + 500;

describe('nextCron', () => {
    describe('cases from the original suite', () => {
        it('every second: the next whole second', () => {
            const after = NOW;
            const at = nextCron(cron({ days: '*', hours: '*', minutes: '*', seconds: '*' }), { after });
            expect(wall(at)).toBe('2023-11-20 10:30:16');
            expect(at - after).toBe(500);
        });

        it('finds the next minute', () => {
            expect(next({ hours: 10, minutes: 31, seconds: 0 }, NOW)).toBe('2023-11-20 10:31:00');
        });

        it('finds the next hour', () => {
            expect(next({ hours: 11, minutes: 0, seconds: 0 }, NOW)).toBe('2023-11-20 11:00:00');
        });

        it('finds the next day when today\'s time has passed', () => {
            expect(next({ days: ['Tuesday'], hours: 10, minutes: 30, seconds: 0 }, NOW)).toBe('2023-11-21 10:30:00');
        });

        it('wraps to next week when no other day matches this week (days as an array)', () => {
            expect(next({ days: ['Sunday'], hours: 9, minutes: 0, seconds: 0 }, NOW)).toBe('2023-11-26 09:00:00');
        });
    });

    it('later today when the time is still ahead', () => {
        expect(next({ hours: 17 }, NOW)).toBe('2023-11-20 17:00:00');
    });

    it('tomorrow when today\'s last time has passed', () => {
        expect(next({ hours: '9,10' }, NOW)).toBe('2023-11-21 09:00:00');
    });

    it('accepts short day names (used to hang the old scheduler)', () => {
        expect(next({ days: 'Mon,Wed', hours: 3 }, NOW)).toBe('2023-11-22 03:00:00');
        expect(next({ days: 'Mo', hours: 11 }, NOW)).toBe('2023-11-20 11:00:00');
    });

    it('uses the smallest hour after rollover, regardless of input order', () => {
        // The old code used hours[0] as typed: '15,9' restarted at 15.
        expect(next({ hours: '15,9' }, local(2023, 11, 20, 16))).toBe('2023-11-21 09:00:00');
    });

    it('steps through minutes within an hour and carries into the next hour', () => {
        expect(next({ minutes: '*/15' }, local(2023, 11, 20, 10, 44, 59))).toBe('2023-11-20 10:45:00');
        expect(next({ minutes: '*/15' }, local(2023, 11, 20, 10, 45))).toBe('2023-11-20 11:00:00');
        expect(next({ minutes: '0,30', seconds: '0,30' }, local(2023, 11, 20, 10, 30, 30))).toBe('2023-11-20 11:00:00');
    });

    it('is strictly after the cursor, even exactly on a matching time', () => {
        const at = local(2023, 11, 20, 9);
        expect(next({ hours: 9 }, at)).toBe('2023-11-21 09:00:00');
        expect(next({ hours: 9 }, at - 1)).toBe('2023-11-20 09:00:00');
    });

    it('weekdays skip the weekend', () => {
        expect(next({ days: 'weekdays', hours: 8 }, local(2023, 11, 24, 9))).toBe('2023-11-27 08:00:00'); // Fri → Mon
    });

    describe('day of month and month', () => {
        it('runs on a day of the month, rolling over month ends', () => {
            expect(next({ daysOfMonth: 1 }, NOW)).toBe('2023-12-01 00:00:00');
            expect(next({ daysOfMonth: 31 }, local(2023, 11, 20))).toBe('2023-12-31 00:00:00');
            // April has no 31st: the next one is in May
            expect(next({ daysOfMonth: 31 }, local(2024, 4, 1))).toBe('2024-05-31 00:00:00');
        });

        it('finds February 29 in the next leap year', () => {
            expect(next({ daysOfMonth: 29, months: 'Feb' }, local(2024, 3, 1))).toBe('2028-02-29 00:00:00');
        });

        it('skips whole months that do not match, across the year end', () => {
            expect(next({ months: 'Jan' }, NOW)).toBe('2024-01-01 00:00:00');
            expect(next({ months: 'Mar,Sep', daysOfMonth: 15, hours: 12 }, NOW)).toBe('2024-03-15 12:00:00');
            expect(next({ months: 'Nov', daysOfMonth: 20, hours: 11 }, NOW)).toBe('2023-11-20 11:00:00');
        });

        it('requires both day fields to match: the first Monday of the month', () => {
            const firstMonday = { daysOfMonth: '1-7', days: 'Mon', hours: 9 } as const;
            expect(next(firstMonday, NOW)).toBe('2023-12-04 09:00:00');
            expect(next(firstMonday, local(2023, 12, 4, 9))).toBe('2024-01-01 09:00:00');
        });

        it('runs at most once a year on Friday the 13th in some years, and still finds it', () => {
            expect(next({ daysOfMonth: 13, days: 'Fri' }, NOW)).toBe('2024-09-13 00:00:00');
        });
    });
});
