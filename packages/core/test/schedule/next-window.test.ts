import { describe, expect, it } from 'vitest';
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
            const at = nextWindow(windowOf({ between: '10:30-11:00' }), { after: local(2023, 11, 20, 10, 15) }, { random });
            expect(at).toBeGreaterThanOrEqual(local(2023, 11, 20, 10, 30));
            expect(at).toBeLessThanOrEqual(local(2023, 11, 20, 11));
            expect(at % 1000).toBe(0);
        }
    });

    it('a zero-length window runs exactly at its time', () => {
        expect(pick({ between: '07:45-07:45' }, local(2023, 11, 20, 8), HIGHEST)).toBe('2023-11-21 07:45:00');
    });
});
