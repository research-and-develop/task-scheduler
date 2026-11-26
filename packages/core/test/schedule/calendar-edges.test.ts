import { describe, expect, it } from 'vitest';
import { nextRunAt } from '../../src/schedule/next-run.ts';
import { parseSchedule } from '../../src/schedule/parse.ts';
import type { ScheduleInput } from '../../src/schedule/types.ts';
import { local, wall } from '../helpers/local.ts';

const LOWEST = { random: () => 0 };
const next = (input: ScheduleInput, after: number) => wall(nextRunAt(parseSchedule(input), { after }, LOWEST));

describe('month, year and leap-day boundaries', () => {
    const window = { between: '09:00-11:00' };

    it.each([
        ['Jan 31', local(2023, 1, 31, 18), '2023-02-01 09:00:00'],
        ['Apr 30', local(2023, 4, 30, 18), '2023-05-01 09:00:00'],
        ['Feb 28 (non-leap)', local(2023, 2, 28, 18), '2023-03-01 09:00:00'],
        ['Feb 28 (leap year)', local(2024, 2, 28, 18), '2024-02-29 09:00:00'],
        ['Feb 29', local(2024, 2, 29, 18), '2024-03-01 09:00:00'],
        ['Nov 30 (hung the old scheduler)', local(2026, 11, 30, 11), '2026-12-01 09:00:00'],
        ['Dec 31', local(2023, 12, 31, 18), '2024-01-01 09:00:00']
    ])('window after it passed on %s → next month', (_label, after, expected) => {
        expect(next(window, after)).toBe(expected);
    });

    it('cron rolls over the year at the last second', () => {
        expect(next({ seconds: '*' }, local(2023, 12, 31, 23, 59, 59))).toBe('2024-01-01 00:00:00');
        expect(next({ hours: 0 }, local(2023, 12, 31, 12))).toBe('2024-01-01 00:00:00');
    });

    it('"Mondays only" starting from Sunday Dec 31', () => {
        expect(next({ days: 'Mon', hours: 9 }, local(2023, 12, 31, 12))).toBe('2024-01-01 09:00:00');
        expect(next({ between: '09:00-10:00', days: 'Mon' }, local(2023, 12, 31, 12))).toBe('2024-01-01 09:00:00');
    });

    it('weekly schedule across a month end', () => {
        expect(next({ days: 'Fri', hours: 17 }, local(2023, 11, 25, 9))).toBe('2023-12-01 17:00:00');
    });
});
