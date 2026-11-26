import { describe, expect, it } from 'vitest';
import {
    addDays,
    dayOfWeek,
    fromWallClock,
    nextWholeSecond,
    secondsOfDay,
    toWallClock
} from '../../src/time/calendar.ts';
import { local } from '../helpers/local.ts';

describe('calendar', () => {
    it('round-trips wall-clock readings', () => {
        const ms = local(2023, 11, 20, 10, 30, 15);
        const wall = toWallClock(ms);
        expect(wall).toEqual({ year: 2023, month: 10, day: 20, hours: 10, minutes: 30, seconds: 15 });
        expect(fromWallClock(wall, secondsOfDay(wall))).toBe(ms);
    });

    it.each([
        [{ year: 2023, month: 0, day: 31 }, 1, { year: 2023, month: 1, day: 1 }],
        [{ year: 2023, month: 1, day: 28 }, 1, { year: 2023, month: 2, day: 1 }],
        [{ year: 2024, month: 1, day: 28 }, 1, { year: 2024, month: 1, day: 29 }],
        [{ year: 2023, month: 11, day: 31 }, 1, { year: 2024, month: 0, day: 1 }],
        [{ year: 2024, month: 0, day: 1 }, -1, { year: 2023, month: 11, day: 31 }],
        [{ year: 2023, month: 3, day: 30 }, 7, { year: 2023, month: 4, day: 7 }]
    ])('addDays(%j, %i) = %j', (date, days, expected) => {
        expect(addDays(date, days)).toEqual(expected);
    });

    it('numbers days 0 (Sunday) to 6 (Saturday)', () => {
        expect(dayOfWeek({ year: 2023, month: 10, day: 19 })).toBe(0);
        expect(dayOfWeek({ year: 2023, month: 10, day: 20 })).toBe(1);
        expect(dayOfWeek({ year: 2023, month: 10, day: 25 })).toBe(6);
    });

    it('rounds up to the next whole second, strictly after', () => {
        expect(nextWholeSecond(1_000)).toBe(2_000);
        expect(nextWholeSecond(1_001)).toBe(2_000);
        expect(nextWholeSecond(1_999)).toBe(2_000);
    });
});
