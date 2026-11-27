import { describe, expect, it } from 'vitest';
import { ScheduleError } from '../../src/errors.ts';
import { parseDaysOfMonth } from '../../src/schedule/days-of-month.ts';
import { nextRuns } from '../../src/schedule/next-run.ts';
import { parseSchedule } from '../../src/schedule/parse.ts';
import type { FieldInput, ScheduleInput } from '../../src/schedule/types.ts';
import { local, wall } from '../helpers/local.ts';

const PATH = 'schedule.daysOfMonth';
const runs = (input: ScheduleInput, count: number, after = local(2024, 1, 1)) =>
    nextRuns(input, count, { after: new Date(after) }).map(date => wall(date)?.slice(0, 10));

describe('parseDaysOfMonth', () => {
    it.each<[FieldInput, number[]]>([
        ['L', [-1]],
        ['l', [-1]],
        ['L-1', [-2]],
        ['L-30', [-31]],
        ['1,15,L', [-1, 1, 15]],
        [' L , 1 ', [-1, 1]],
        ['L-2,L,L', [-3, -1]],
        [-1, [-1]],
        [-31, [-31]],
        [[1, -1], [-1, 1]],
        [[15, -2, 1, -10], [-10, -2, 1, 15]],
        ['*', Array.from({ length: 31 }, (_, i) => i + 1)],
        ['1-3', [1, 2, 3]],
        [5, [5]]
    ])('%j → %j (negatives first, sorted, unique)', (input, expected) => {
        expect(parseDaysOfMonth(input, PATH)).toEqual(expected);
    });

    it('returns a frozen list', () => {
        expect(Object.isFrozen(parseDaysOfMonth('1,L', PATH))).toBe(true);
        expect(Object.isFrozen(parseDaysOfMonth('L', PATH))).toBe(true);
    });

    it.each<[FieldInput, RegExp]>([
        ['L-0', /write "L" for the last day, not "L-0"/],
        ['L-31', /"L-n" takes n from 1 to 30/],
        ['-1', /write "L" \(or the number -1\)/],
        ['-3', /write "L-2" \(or the number -3\)/],
        ['1,-3', /write "L-2"/],
        ['L/2', /can't take a step/],
        ['L-3-L', /can't form a range/],
        ['L-3-5', /can't form a range/],
        ['1-L', /can't form a range/],
        ['LW', /"W" \(nearest weekday\) in "LW" isn't supported/],
        ['15W', /"W" \(nearest weekday\) in "15W" isn't supported/],
        [0, /0 is not a whole number from 1 to 31/],
        [-32, /from -31 to -1/],
        [-1.5, /from -31 to -1/],
        [[1, -32], /from -31 to -1/],
        [[], /must not be an empty list/]
    ])('rejects %j', (input, message) => {
        expect(() => parseDaysOfMonth(input, PATH)).toThrow(ScheduleError);
        expect(() => parseDaysOfMonth(input, PATH)).toThrow(message);
        expect(() => parseDaysOfMonth(input, PATH)).toThrow(expect.objectContaining({ path: PATH }));
    });
});

describe('days counted from the end of the month', () => {
    it('L is the last day, in short months and in February of leap and common years', () => {
        expect(runs({ daysOfMonth: 'L' }, 5)).toEqual(['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30', '2024-05-31']);
        expect(runs({ daysOfMonth: 'L', months: 'Feb' }, 3)).toEqual(['2024-02-29', '2025-02-28', '2026-02-28']);
    });

    it('L-n is n days before the last day', () => {
        expect(runs({ daysOfMonth: 'L-1' }, 3)).toEqual(['2024-01-30', '2024-02-28', '2024-03-30']);
        expect(runs({ cron: '0 0 L-2 * *' }, 2)).toEqual(['2024-01-29', '2024-02-27']);
    });

    it('a list mixes both ends: the first and the last day', () => {
        expect(runs({ daysOfMonth: [1, -1] }, 4)).toEqual(['2024-01-31', '2024-02-01', '2024-02-29', '2024-03-01']);
        expect(runs({ daysOfMonth: '1,15,L' }, 4, local(2024, 2, 2))).toEqual(['2024-02-15', '2024-02-29', '2024-03-01', '2024-03-15']);
    });

    it('a value matching the same day twice runs once: -31 is the 1st of a 31-day month', () => {
        const newYearsEve = local(2023, 12, 31);
        expect(runs({ daysOfMonth: [1, -31] }, 3, newYearsEve)).toEqual(['2024-01-01', '2024-02-01', '2024-03-01']);
        expect(runs({ daysOfMonth: -31 }, 3, newYearsEve)).toEqual(['2024-01-01', '2024-03-01', '2024-05-01']);
    });

    it('combines with a weekday: the last day of the month, if it is a Friday', () => {
        expect(runs({ daysOfMonth: 'L', days: 'Fri' }, 3)).toEqual(['2024-05-31', '2025-01-31', '2025-02-28']);
    });

    it('cron strings take L and L-n in day-of-month', () => {
        expect(parseSchedule({ cron: '0 0 L * *' })).toMatchObject({ daysOfMonth: [-1] });
        expect(parseSchedule({ cron: '0 0 1,L-1,L * *' })).toMatchObject({ daysOfMonth: [-2, -1, 1] });
    });

    it.each<[string, RegExp]>([
        ['0 0 LW * *', /"W" \(nearest weekday\)/],
        ['0 0 15W * *', /"W" \(nearest weekday\)/],
        ['0 0 L/2 * *', /can't take a step/],
        ['0 0 L-3-5 * *', /can't form a range/],
        ['0 0 L * Mon', /restricts both day-of-month \(L\) and day-of-week \(Mon\)/]
    ])('cron %s is rejected', (cron, message) => {
        expect(() => parseSchedule({ cron })).toThrow(message);
    });

    it('the canonical form with negatives loads again unchanged', () => {
        const canonical = parseSchedule({ daysOfMonth: '15,L,1,L-2', hours: 6 });
        expect(canonical).toMatchObject({ daysOfMonth: [-3, -1, 1, 15] });
        expect(parseSchedule(JSON.parse(JSON.stringify(canonical)))).toEqual(canonical);
    });
});
