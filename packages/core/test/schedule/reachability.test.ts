import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { nextRunAt } from '../../src/schedule/next-run.ts';
import { parseSchedule } from '../../src/schedule/parse.ts';
import type { ScheduleInput } from '../../src/schedule/types.ts';
import { local, wall } from '../helpers/local.ts';

describe('one general check that a schedule can run', () => {
    it.each<[ScheduleInput, RegExp, string]>([
        [{ daysOfMonth: 31, months: 'Feb' }, /day 31 never occurs in month 2/, 'schedule.daysOfMonth'],
        [{ daysOfMonth: '30,31', months: 'Feb' }, /day 30,31 never occurs in month 2/, 'schedule.daysOfMonth'],
        [{ daysOfMonth: -31, months: 'Apr,Feb' }, /day L-30 never occurs in month 2,4/, 'schedule.daysOfMonth'],
        [{ daysOfMonth: 'L-29', months: 'Feb' }, /day L-29 never occurs in month 2/, 'schedule.daysOfMonth'],
        // A single match per 28-year cycle: February 29 falls on each weekday once.
        [{ daysOfMonth: 29, months: 'Feb', days: 'Mon' }, /only once every 28 years/, 'schedule'],
        // The 5th Monday of February needs February 29 to be a Monday.
        [{ days: 'Mon', nth: 5, months: 'Feb' }, /only once every 28 years/, 'schedule'],
        // 1 January is a Monday in 2035, then not again until 2046.
        [{ months: 'Jan', daysOfMonth: 1, days: 'Mon' }, /only once every 11 years/, 'schedule'],
        [{ daysOfMonth: 'L', months: 'Feb', days: 'Sun' }, /only once every 11 years/, 'schedule'],
        [{ daysOfMonth: 13, months: 'Jan,Feb', days: 'Fri' }, /only once every 6 years/, 'schedule']
    ])('%j', (input, message, path) => {
        expect(() => parseSchedule(input)).toThrow(message);
        expect(() => parseSchedule(input)).toThrow(expect.objectContaining({ code: ErrorCode.INVALID_SCHEDULE, path }));
    });

    it('accepts rare dates that still come round within the search horizon', () => {
        // February 29 on any weekday: every 4 years.
        expect(wall(nextRunAt(parseSchedule({ daysOfMonth: 29, months: 'Feb' }), { after: local(2024, 3, 1) }, { random: () => 0 }))).toBe(
            '2028-02-29 00:00:00'
        );
        expect(() => parseSchedule({ daysOfMonth: 13, days: 'Fri' })).not.toThrow();
        expect(() => parseSchedule({ days: 'Sun', nth: 5, months: 'Jan,Jul' })).not.toThrow();
        expect(() => parseSchedule({ days: 'Fri', nth: 5, months: 'Feb,Mar' })).not.toThrow();
    });

    it('every accepted rare schedule finds its next run from any day of the cycle', () => {
        const schedules: ScheduleInput[] = [
            { days: 'Sun', nth: 5, months: 'Jan,Jul' },
            { days: 'Fri', nth: 5, months: 'Feb,Mar' },
            { daysOfMonth: 13, days: 'Fri' }
        ];
        for (const input of schedules) {
            const schedule = parseSchedule(input);
            for (let after = local(2024, 1, 1); after < local(2052, 1, 1); after += 97 * 86_400_000) {
                expect(nextRunAt(schedule, { after }, { random: () => 0 })).toBeGreaterThan(after);
            }
        }
    });
});
