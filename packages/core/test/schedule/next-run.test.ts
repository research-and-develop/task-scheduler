import { describe, expect, it } from 'vitest';
import { matches } from '../../src/schedule/matches.ts';
import { nextRun, nextRunAt } from '../../src/schedule/next-run.ts';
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
    });
});
