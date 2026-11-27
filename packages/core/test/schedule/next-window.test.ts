import { describe, expect, it } from 'vitest';
import { matches } from '../../src/schedule/matches.ts';
import { nextWindow } from '../../src/schedule/next-window.ts';
import { parseSchedule } from '../../src/schedule/parse.ts';
import type { Schedule, ScheduleInput } from '../../src/schedule/types.ts';
import { seededRandom } from '../../src/testing.ts';
import type { Random } from '../../src/time/random.ts';
import { local, wall } from '../helpers/local.ts';

type Window = Extract<Schedule, { kind: 'window' }>;
const windowOf = (input: ScheduleInput) => parseSchedule(input) as Window;
const LOWEST: Random = () => 0;
const HIGHEST: Random = () => 0.999999;

const pick = (input: ScheduleInput, after: number, random: Random, last?: number) =>
    wall(nextWindow(windowOf(input), last === undefined ? { after } : { after, last }, { random }));

describe('nextWindow', () => {
    const schedule = { between: '10:00-12:00' };

    it('before the window: anywhere in today\'s window, both ends inclusive', () => {
        const after = local(2023, 11, 20, 9);
        expect(pick(schedule, after, LOWEST)).toBe('2023-11-20 10:00:00');
        expect(pick(schedule, after, HIGHEST)).toBe('2023-11-20 12:00:00');
    });

    it('inside the window: only the remaining part', () => {
        const after = local(2023, 11, 20, 10, 30);
        expect(pick(schedule, after, LOWEST)).toBe('2023-11-20 10:30:01');
        expect(pick(schedule, after, HIGHEST)).toBe('2023-11-20 12:00:00');
    });

    it('after the window: tomorrow\'s window', () => {
        expect(pick(schedule, local(2023, 11, 20, 18), LOWEST)).toBe('2023-11-21 10:00:00');
    });

    it('runs at most once per window', () => {
        const ranAt = local(2023, 11, 20, 10, 15);
        expect(pick(schedule, ranAt, LOWEST, ranAt)).toBe('2023-11-21 10:00:00');
    });

    it('next allowed day when the window passed (days as an array, used to hang)', () => {
        const monday4pm = local(2023, 11, 20, 16);
        expect(pick({ between: '09:00-11:00', days: ['Tuesday'] }, monday4pm, LOWEST)).toBe('2023-11-21 09:00:00');
    });

    it('same weekday next week when that day\'s window already ran', () => {
        const ranAt = local(2023, 11, 20, 9, 30);
        expect(pick({ between: '09:00-11:00', days: 'Mon' }, ranAt, LOWEST, ranAt)).toBe('2023-11-27 09:00:00');
    });

    it('handles a one-minute window (old suite: 10:00-10:01)', () => {
        const after = local(2023, 11, 20, 10);
        expect(pick({ between: '10:00-10:01', days: ['Monday'] }, after, LOWEST)).toBe('2023-11-20 10:00:01');
        expect(pick({ between: '10:00-10:01', days: ['Monday'] }, after, HIGHEST)).toBe('2023-11-20 10:01:00');
    });

    it('window 10:30-11:00 picked from 10:15 stays inside it (old suite)', () => {
        const random = seededRandom(3);
        for (let i = 0; i < 200; i++) {
            const at = nextWindow(windowOf({ between: '10:30-11:00' }), { after: local(2023, 11, 20, 10, 15) }, { random })!;
            expect(at).toBeGreaterThanOrEqual(local(2023, 11, 20, 10, 30));
            expect(at).toBeLessThanOrEqual(local(2023, 11, 20, 11));
            expect(at % 1000).toBe(0);
        }
    });

    it('a zero-length window runs exactly at its time', () => {
        expect(pick({ between: '07:45-07:45' }, local(2023, 11, 20, 8), HIGHEST)).toBe('2023-11-21 07:45:00');
    });
});

describe('nextWindow: windows that cross midnight', () => {
    // Friday 24 November 2023 into Saturday 25.
    const fridayNight = { between: '22:00-02:00', days: 'Fri' } as const;

    it('before the window: anywhere from 22:00 on the start day to 02:00 the next day', () => {
        const after = local(2023, 11, 24, 12);
        expect(pick(fridayNight, after, LOWEST)).toBe('2023-11-24 22:00:00');
        expect(pick(fridayNight, after, HIGHEST)).toBe('2023-11-25 02:00:00');
    });

    it('inside the window before midnight: the rest of it', () => {
        const after = local(2023, 11, 24, 23, 30);
        expect(pick(fridayNight, after, LOWEST)).toBe('2023-11-24 23:30:01');
        expect(pick(fridayNight, after, HIGHEST)).toBe('2023-11-25 02:00:00');
    });

    it('inside the window after midnight: the window started yesterday, and Saturday need not be allowed', () => {
        const after = local(2023, 11, 25, 1);
        expect(pick(fridayNight, after, LOWEST)).toBe('2023-11-25 01:00:01');
        expect(pick(fridayNight, after, HIGHEST)).toBe('2023-11-25 02:00:00');
    });

    it('after the window: next Friday', () => {
        expect(pick(fridayNight, local(2023, 11, 25, 3), LOWEST)).toBe('2023-12-01 22:00:00');
    });

    it('runs at most once per window, also after midnight', () => {
        const ranAt = local(2023, 11, 24, 22, 15);
        expect(pick(fridayNight, local(2023, 11, 25, 0, 30), LOWEST, ranAt)).toBe('2023-12-01 22:00:00');
        const ranAfterMidnight = local(2023, 11, 25, 1, 30);
        expect(pick(fridayNight, ranAfterMidnight, LOWEST, ranAfterMidnight)).toBe('2023-12-01 22:00:00');
    });

    it('a daily overnight window runs once a night', () => {
        const daily = { between: '23:00-01:00' };
        const ranAt = local(2023, 11, 20, 0, 30); // in Sunday night's window
        expect(pick(daily, ranAt, LOWEST, ranAt)).toBe('2023-11-20 23:00:00');
    });

    it('22:00-00:00 ends at midnight the next day', () => {
        expect(pick({ between: '22:00-00:00' }, local(2023, 11, 20, 12), HIGHEST)).toBe('2023-11-21 00:00:00');
    });

    it('keeps the pick uniform over the remaining whole seconds', () => {
        const random = seededRandom(5);
        const after = local(2023, 11, 24, 12);
        for (let i = 0; i < 200; i++) {
            const at = nextWindow(windowOf(fridayNight), { after }, { random })!;
            expect(at).toBeGreaterThanOrEqual(local(2023, 11, 24, 22));
            expect(at).toBeLessThanOrEqual(local(2023, 11, 25, 2));
            expect(at % 1000).toBe(0);
        }
    });
});

describe('matches: windows that cross midnight', () => {
    const fridayNight = parseSchedule({ between: '22:00-02:00', days: 'Fri' });

    it.each([
        [local(2023, 11, 24, 22), true], // Friday 22:00, the start
        [local(2023, 11, 24, 23, 59, 59), true],
        [local(2023, 11, 25, 0), true], // Saturday, but the window started on Friday
        [local(2023, 11, 25, 2), true], // the end, inclusive
        [local(2023, 11, 25, 2, 0, 1), false],
        [local(2023, 11, 24, 21, 59, 59), false],
        [local(2023, 11, 24, 1), false], // Friday early hours belong to Thursday's window
        [local(2023, 11, 25, 22), false], // Saturday night isn't allowed
        [local(2023, 11, 24, 23) + 500, false] // not a whole second
    ])('%s → %s', (ms, expected) => {
        expect(matches(fridayNight, ms)).toBe(expected);
    });

    it('a same-day window never uses the early-hours branch', () => {
        expect(matches(parseSchedule({ between: '09:00-11:00', days: 'Fri' }), local(2023, 11, 25, 10))).toBe(false);
    });
});
