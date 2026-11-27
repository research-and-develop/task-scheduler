import { describe, expect, it } from 'vitest';
import { matches } from '../../src/schedule/matches.ts';
import { MAX_PREVIEW_RUNS, nextRun, nextRunAt, nextRuns } from '../../src/schedule/next-run.ts';
import { parseSchedule } from '../../src/schedule/parse.ts';
import { local, wall } from '../helpers/local.ts';

const env = { random: () => 0 };

describe('nextRunAt', () => {
    it('once: runs while ahead, then never again', () => {
        const at = local(2023, 11, 20, 12);
        const schedule = parseSchedule({ at });
        expect(nextRunAt(schedule, { after: local(2023, 11, 20, 10) }, env)).toBe(at);
        expect(nextRunAt(schedule, { after: at }, env)).toBeNull();
        expect(nextRunAt(schedule, { after: at + 1 }, env)).toBeNull();
    });

    it('interval: a fixed delay after the cursor', () => {
        expect(nextRunAt(parseSchedule({ every: '5m' }), { after: 1_000 }, env)).toBe(301_000);
    });

    it('dispatches cron and window schedules', () => {
        const after = local(2023, 11, 20, 10);
        expect(wall(nextRunAt(parseSchedule({ hours: 11 }), { after }, env))).toBe('2023-11-20 11:00:00');
        expect(wall(nextRunAt(parseSchedule({ between: '12:00-13:00' }), { after }, env))).toBe('2023-11-20 12:00:00');
    });

    it('never modifies its inputs (the old code mutated the caller\'s date)', () => {
        const schedule = parseSchedule({ between: '09:00-11:00', days: 'Tue' });
        const cursor = Object.freeze({ after: local(2023, 11, 20, 16) });
        const before = JSON.stringify({ schedule, cursor });
        nextRunAt(schedule, cursor, env);
        expect(JSON.stringify({ schedule, cursor })).toBe(before);
    });
});

describe('nextRun (public preview)', () => {
    it('takes friendly input and returns a Date', () => {
        const result = nextRun({ hours: 9, days: 'weekdays' }, { after: new Date(local(2023, 11, 24, 10)) });
        expect(wall(result)).toBe('2023-11-27 09:00:00');
    });

    it('returns null for a past one-off and passes `last` to windows', () => {
        expect(nextRun({ at: new Date(0) }, { after: new Date(1000) })).toBeNull();
        const ranAt = new Date(local(2023, 11, 20, 10, 30));
        expect(wall(nextRun({ between: '10:00-11:00' }, { after: ranAt, last: ranAt, random: () => 0 }))).toBe(
            '2023-11-21 10:00:00'
        );
    });

    it('defaults to now', () => {
        const result = nextRun({ every: '1h' });
        expect(result).toBeInstanceOf(Date);
        expect(result!.getTime()).toBeGreaterThan(Date.now());
    });
});

describe('nextRuns (public preview)', () => {
    const after = new Date(local(2023, 11, 20, 10));

    it('lists the next runs in order', () => {
        expect(nextRuns({ hours: '9,17', days: 'weekdays' }, 4, { after }).map(wall)).toEqual([
            '2023-11-20 17:00:00',
            '2023-11-21 09:00:00',
            '2023-11-21 17:00:00',
            '2023-11-22 09:00:00'
        ]);
        expect(nextRuns({ every: '90m' }, 2, { after }).map(wall)).toEqual(['2023-11-20 11:30:00', '2023-11-20 13:00:00']);
    });

    it('gives windows one run per window', () => {
        expect(nextRuns({ between: '12:00-13:00' }, 3, { after, random: () => 0.999999 }).map(wall)).toEqual([
            '2023-11-20 13:00:00',
            '2023-11-21 13:00:00',
            '2023-11-22 13:00:00'
        ]);
    });

    it('stops early when the schedule ends', () => {
        expect(nextRuns({ at: new Date(local(2023, 11, 21)) }, 5, { after })).toHaveLength(1);
        expect(nextRuns({ at: new Date(0) }, 5, { after })).toEqual([]);
    });

    it.each([0, -1, 1.5, MAX_PREVIEW_RUNS + 1, NaN])('rejects a count of %d', count => {
        expect(() => nextRuns({ every: '1m' }, count)).toThrow(RangeError);
    });
});

describe('matches', () => {
    it('checks each schedule kind', () => {
        const nine = local(2023, 11, 20, 9);
        expect(matches(parseSchedule({ hours: 9 }), nine)).toBe(true);
        expect(matches(parseSchedule({ hours: 9 }), nine + 1000)).toBe(false);
        expect(matches(parseSchedule({ hours: 9 }), nine + 1)).toBe(false);
        expect(matches(parseSchedule({ hours: 9, days: 'Tue' }), nine)).toBe(false);
        expect(matches(parseSchedule({ between: '08:00-10:00' }), nine)).toBe(true);
        expect(matches(parseSchedule({ between: '10:00-11:00' }), nine)).toBe(false);
        expect(matches(parseSchedule({ at: nine }), nine)).toBe(true);
        expect(matches(parseSchedule({ every: 5 }), 12_345)).toBe(true);
        expect(matches(parseSchedule({ daysOfMonth: 20 }), local(2023, 11, 20))).toBe(true);
        expect(matches(parseSchedule({ daysOfMonth: 21 }), local(2023, 11, 20))).toBe(false);
        expect(matches(parseSchedule({ months: 'Nov', days: 'Mon' }), local(2023, 11, 20))).toBe(true);
        expect(matches(parseSchedule({ months: 'Dec', days: 'Mon' }), local(2023, 11, 20))).toBe(false);
    });
});
