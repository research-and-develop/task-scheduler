import { describe, expect, it } from 'vitest';
import { matches } from '../../src/schedule/matches.ts';
import { nextRunAt } from '../../src/schedule/next-run.ts';
import { parseSchedule } from '../../src/schedule/parse.ts';
import type { ScheduleInput } from '../../src/schedule/types.ts';
import { local } from '../helpers/local.ts';

/** A calendar day, worked out without the scheduler's calendar code. */
interface Day {
    year: number;
    /** 1-12 */
    month: number;
    day: number;
    weekday: number;
    monthDays: number;
}

/** Which occurrence of its weekday a day is: 1 for days 1-7, 2 for 8-14... */
const nthOf = (d: Day) => Math.ceil(d.day / 7);
const isLastOfWeekday = (d: Day) => d.day + 7 > d.monthDays;

/** Each schedule runs at noon (never inside a DST change) on the days its oracle accepts. */
const CASES: readonly [ScheduleInput, (d: Day) => boolean][] = [
    [{ daysOfMonth: 'L', hours: 12 }, d => d.day === d.monthDays],
    [{ daysOfMonth: 'L-3', hours: 12 }, d => d.day === d.monthDays - 3],
    [{ cron: '0 12 L-1 * *' }, d => d.day === d.monthDays - 1],
    [{ daysOfMonth: [1, -1], hours: 12 }, d => d.day === 1 || d.day === d.monthDays],
    [{ daysOfMonth: 'L', days: 'Fri', hours: 12 }, d => d.day === d.monthDays && d.weekday === 5],
    [{ daysOfMonth: 'L', months: 'Feb', hours: 12 }, d => d.month === 2 && d.day === d.monthDays],
    [{ days: 'Fri', nth: 'last', hours: 12 }, d => d.weekday === 5 && isLastOfWeekday(d)],
    [{ cron: '0 12 * * FRI#L' }, d => d.weekday === 5 && isLastOfWeekday(d)],
    [{ days: 'Tue', nth: [2, 4], hours: 12 }, d => d.weekday === 2 && (nthOf(d) === 2 || nthOf(d) === 4)],
    [{ days: 'Mon', nth: 5, hours: 12 }, d => d.weekday === 1 && nthOf(d) === 5],
    [{ cron: '0 12 * * SUN#3' }, d => d.weekday === 0 && nthOf(d) === 3],
    [
        { days: 'Sun', nth: [1, 'last'], months: 'Mar,Oct', hours: 12 },
        d => (d.month === 3 || d.month === 10) && d.weekday === 0 && (nthOf(d) === 1 || isLastOfWeekday(d))
    ]
];

const FIRST_YEAR = 2023;
const DAYS = 9 * 366;

function* days(): Generator<Day> {
    for (let i = 0; i < DAYS; i++) {
        const utc = new Date(Date.UTC(FIRST_YEAR, 0, 1 + i));
        const year = utc.getUTCFullYear();
        const month = utc.getUTCMonth() + 1;
        yield {
            year,
            month,
            day: utc.getUTCDate(),
            weekday: utc.getUTCDay(),
            monthDays: new Date(Date.UTC(year, month, 0)).getUTCDate()
        };
    }
}

describe('oracle: a brute-force day walk agrees with nextRunAt and matches', () => {
    it.each(CASES)('%j', (input, oracle) => {
        const schedule = parseSchedule(input);
        const expected: number[] = [];
        for (const d of days()) {
            const noon = local(d.year, d.month, d.day, 12);
            expect(matches(schedule, noon), `${d.year}-${d.month}-${d.day}`).toBe(oracle(d));
            if (oracle(d)) expected.push(noon);
        }
        expect(expected.length).toBeGreaterThan(5);

        const found: number[] = [];
        const end = expected.at(-1) ?? 0;
        let after = local(FIRST_YEAR, 1, 1) - 1;
        for (let i = 0; i < expected.length; i++) {
            const next = nextRunAt(schedule, { after }, { random: () => 0 });
            if (next === null || next > end) break;
            found.push(next);
            after = next;
        }
        expect(found).toEqual(expected);
    });
});
