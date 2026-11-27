import { describe, expect, it } from 'vitest';
import { ScheduleError } from '../../src/errors.ts';
import { nextRuns } from '../../src/schedule/next-run.ts';
import { parseSchedule } from '../../src/schedule/parse.ts';
import type { ScheduleInput } from '../../src/schedule/types.ts';
import { local, wall } from '../helpers/local.ts';

const days = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const runs = (input: ScheduleInput, count: number) =>
    nextRuns(input, count, { after: new Date(local(2026, 1, 1)) }).map(date => wall(date));

describe('nth weekday of the month', () => {
    it.each<[ScheduleInput, number[]]>([
        [{ days: 'Fri', nth: 1 }, days(1, 7)],
        [{ days: 'Fri', nth: 4 }, days(22, 28)],
        [{ days: 'Fri', nth: 5 }, days(29, 31)],
        [{ days: 'Fri', nth: 'last' }, days(-7, -1)],
        [{ days: 'Tue', nth: [4, 2] }, [...days(8, 14), ...days(22, 28)]],
        [{ days: 'Mon', nth: [1, 'last'] }, [...days(-7, -1), ...days(1, 7)]],
        [{ days: 'Mon', nth: [1, 1] }, days(1, 7)]
    ])('%j is shorthand for daysOfMonth %j, so the canonical form has no new field', (input, daysOfMonth) => {
        const schedule = parseSchedule(input);
        expect(schedule).toMatchObject({ kind: 'cron', daysOfMonth });
        expect(Object.keys(schedule)).not.toContain('nth');
    });

    it('sits at the day level: finer fields default to 0, coarser ones to every value', () => {
        expect(parseSchedule({ days: 'Fri', nth: 'last' })).toMatchObject({ hours: [0], minutes: [0], seconds: [0], months: days(1, 12) });
    });

    it('the last Friday at 17:00', () => {
        expect(runs({ days: 'Fri', nth: 'last', hours: 17 }, 3)).toEqual([
            '2026-01-30 17:00:00',
            '2026-02-27 17:00:00',
            '2026-03-27 17:00:00'
        ]);
    });

    it('the 2nd and 4th Tuesday', () => {
        expect(runs({ days: 'Tue', nth: [2, 4], hours: 9 }, 4)).toEqual([
            '2026-01-13 09:00:00',
            '2026-01-27 09:00:00',
            '2026-02-10 09:00:00',
            '2026-02-24 09:00:00'
        ]);
    });

    it('the 5th Monday skips the months that have only four', () => {
        expect(runs({ days: 'Mon', nth: 5 }, 3).map(at => at?.slice(0, 10))).toEqual(['2026-03-30', '2026-06-29', '2026-08-31']);
    });

    describe('cron strings: named weekday # 1-5 or L', () => {
        it.each<[string, ScheduleInput]>([
            ['0 17 * * FRI#L', { days: 'Fri', nth: 'last', hours: 17 }],
            ['0 9 * * tue#2', { days: 'Tue', nth: 2, hours: 9 }],
            ['0 9 ? * Mon#1', { days: 'Mon', nth: 1, hours: 9 }],
            ['0 0 9 * Jan SUN#5', { days: 'Sun', nth: 5, hours: 9, months: 'Jan' }]
        ])('%s is the same as %j', (cron, object) => {
            expect(parseSchedule({ cron })).toEqual(parseSchedule(object));
        });

        it.each<[string, RegExp]>([
            ['0 0 * * 5#3', /write the weekday as a name, like FRI#3.*Quartz numbers Sunday 1/],
            ['0 0 * * 5L', /FRI#L for the last Friday/],
            ['0 0 * * FRIL', /FRI#L for the last Friday/],
            ['0 0 * * L', /Quartz reads it as Saturday/],
            ['0 0 * * *#2', /"#" needs one named weekday/],
            ['0 0 * * ?#2', /"#" needs one named weekday/],
            ['0 0 * * MON#1,FRI#L', /exactly one weekday/],
            ['0 0 * * MON-FRI#1', /exactly one weekday/],
            ['0 0 * * FRI#6', /must be 1 to 5, or L/],
            ['0 0 * * FRI#', /must be 1 to 5, or L/],
            ['0 0 1 * FRI#3', /day-of-month must be \* or \?/],
            ['0 0 * * FUNDAY#1', /unknown day "FUNDAY"/],
            ['0 0 * * WEEKDAYS#1', /"days" must be a single weekday/]
        ])('%s is rejected', (cron, message) => {
            expect(() => parseSchedule({ cron })).toThrow(ScheduleError);
            expect(() => parseSchedule({ cron })).toThrow(message);
        });
    });

    describe('errors, in the order they are checked', () => {
        it.each<[unknown, RegExp, string]>([
            [{ nth: 1 }, /"days" must be a single weekday/, 'schedule.nth'],
            [{ nth: 1, daysOfMonth: 5 }, /"days" must be a single weekday/, 'schedule.nth'],
            [{ days: '*', nth: 1 }, /"days" must be a single weekday/, 'schedule.nth'],
            [{ days: 'Su-Sa', nth: 1 }, /"days" must be a single weekday/, 'schedule.nth'],
            [{ days: 'Mon-Fri', nth: 1 }, /"days" must be a single weekday; use one task per weekday/, 'schedule.nth'],
            [{ days: 'Mon', nth: 1, daysOfMonth: '*' }, /use "nth" or "daysOfMonth", not both/, 'schedule'],
            [{ between: '09:00-10:00', days: 'Mon', nth: 1 }, /time window has no day of the month/, 'schedule.nth'],
            [{ days: 'Mon', nth: 6 }, /6 is not 1 to 5 or "last"/, 'schedule.nth'],
            [{ days: 'Mon', nth: 0 }, /0 is not 1 to 5/, 'schedule.nth'],
            [{ days: 'Mon', nth: '2' }, /"2" is not 1 to 5/, 'schedule.nth'],
            [{ days: 'Mon', nth: 'Last' }, /"Last" is not 1 to 5/, 'schedule.nth'],
            [{ days: 'Mon', nth: [] }, /must not be an empty list/, 'schedule.nth']
        ])('%j', (input, message, path) => {
            expect(() => parseSchedule(input as ScheduleInput)).toThrow(message);
            expect(() => parseSchedule(input as ScheduleInput)).toThrow(expect.objectContaining({ path }));
        });
    });
});
