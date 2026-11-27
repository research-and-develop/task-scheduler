import { describe, expect, it } from 'vitest';
import { ScheduleError } from '../../src/errors.ts';
import { parseBound } from '../../src/schedule/bounds.ts';
import { matches } from '../../src/schedule/matches.ts';
import { nextRun, nextRunAt, nextRuns } from '../../src/schedule/next-run.ts';
import { parseSchedule } from '../../src/schedule/parse.ts';
import type { ScheduleInput } from '../../src/schedule/types.ts';
import { local, wall } from '../helpers/local.ts';

const env = { random: () => 0 };
const MONDAY = local(2023, 11, 20, 10);
const series = (input: ScheduleInput, count = 10, after = MONDAY) =>
    nextRuns(input, count, { after: new Date(after), random: () => 0 }).map(date => wall(date));

describe('parseBound', () => {
    it('takes a Date, epoch ms, or an ISO string (no offset means local time)', () => {
        expect(parseBound(new Date(MONDAY), 'from', 'p')).toBe(MONDAY);
        expect(parseBound(MONDAY, 'from', 'p')).toBe(MONDAY);
        expect(parseBound('2023-11-20T10:00', 'from', 'p')).toBe(MONDAY);
        expect(parseBound('2023-11-20T10:00:00Z', 'from', 'p')).toBe(Date.UTC(2023, 10, 20, 10));
    });

    it('reads a date-only string as local midnight for from, and the end of that local day for until', () => {
        expect(parseBound('2026-12-24', 'from', 'p')).toBe(local(2026, 12, 24));
        expect(parseBound('2026-12-24', 'until', 'p')).toBe(local(2026, 12, 25) - 1);
        expect(parseBound('2024-02-29', 'until', 'p')).toBe(local(2024, 3, 1) - 1);
    });

    it.each<[unknown, RegExp]>([
        ['soon', /expected a valid Date/],
        ['2026-02-30', /"2026-02-30" is not a date that exists/],
        ['2026-13-01', /is not a date that exists/],
        [new Date(NaN), /expected a valid Date/],
        [Infinity, /expected a valid Date/],
        [null, /expected a valid Date/],
        [true, /expected a valid Date/]
    ])('rejects %j', (value, message) => {
        expect(() => parseBound(value, 'from', 'schedule.from')).toThrow(message);
        expect(() => parseBound(value, 'from', 'schedule.from')).toThrow(expect.objectContaining({ path: 'schedule.from' }));
    });
});

describe('parsing bounds', () => {
    it('adds from, until and times to every repeating form, and leaves them out when not set', () => {
        const from = local(2026, 12, 1, 9);
        const until = local(2026, 12, 25) - 1;
        expect(parseSchedule({ every: '1h', from: '2026-12-01T09:00', until: '2026-12-24' })).toEqual({
            kind: 'interval',
            everyMs: 3_600_000,
            from,
            until
        });
        expect(parseSchedule({ cron: '0 9 * * Mon', times: 4 })).toMatchObject({ kind: 'cron', times: 4 });
        expect(parseSchedule({ hours: 9, from })).toMatchObject({ kind: 'cron', from });
        expect(parseSchedule({ between: '09:00-10:00', times: 2 })).toMatchObject({ kind: 'window', times: 2 });
        expect(Object.keys(parseSchedule({ every: '1h', from: undefined, times: undefined }))).toEqual(['kind', 'everyMs']);
    });

    it('rounds from up and until down to whole seconds for cron and window schedules, not for intervals', () => {
        const from = local(2026, 12, 1, 9) + 500;
        const until = local(2026, 12, 2, 9) + 500;
        expect(parseSchedule({ hours: '*', from, until })).toMatchObject({ from: from + 500, until: until - 500 });
        expect(parseSchedule({ between: '09:00-10:00', from, until })).toMatchObject({ from: from + 500, until: until - 500 });
        expect(parseSchedule({ every: '1h', from, until })).toMatchObject({ from, until });
        // A sub-second from can't let 09:00:00 through.
        expect(wall(nextRun({ hours: 9, from }, { after: new Date(local(2026, 11, 30)) }))).toBe('2026-12-02 09:00:00');
    });

    it('freezes the bounded schedule and loads its canonical JSON back unchanged', () => {
        const schedule = parseSchedule({ cron: '0 9 * * Mon', from: '2026-01-01', until: '2026-12-31', times: 10 });
        expect(Object.isFrozen(schedule)).toBe(true);
        expect(parseSchedule(JSON.parse(JSON.stringify(schedule)))).toEqual(schedule);
    });

    it.each<[unknown, RegExp, string]>([
        [{ at: MONDAY, from: MONDAY }, /one-off schedule takes only "at"; remove "from"/, 'schedule'],
        [{ at: MONDAY, times: 2 }, /remove "times"/, 'schedule'],
        [{ every: '1h', from: '2026-12-02', until: '2026-12-01' }, /is before "from"/, 'schedule.until'],
        [{ every: '1h', times: 0 }, /whole number from 1 to 1000000, got 0/, 'schedule.times'],
        [{ every: '1h', times: 2.5 }, /got 2.5/, 'schedule.times'],
        [{ every: '1h', times: 1_000_001 }, /got 1000001/, 'schedule.times'],
        [{ every: '1h', times: '3' }, /got "3"/, 'schedule.times'],
        [{ cron: '0 9 * * *', from: 'later' }, /expected a valid Date/, 'schedule.from'],
        [{ kind: 'interval', everyMs: 1000, until: 'x' }, /expected a valid Date/, 'schedule.until'],
        [{ kind: 'window', startSec: 0, endSec: 60, daysOfWeek: [1], times: -1 }, /got -1/, 'schedule.times']
    ])('rejects %j', (input, message, path) => {
        expect(() => parseSchedule(input as ScheduleInput)).toThrow(ScheduleError);
        expect(() => parseSchedule(input as ScheduleInput)).toThrow(message);
        expect(() => parseSchedule(input as ScheduleInput)).toThrow(expect.objectContaining({ path }));
    });

    it('accepts an until already in the past: the schedule just has no more runs', () => {
        expect(nextRun({ every: '1h', until: '2020-01-01' }, { after: new Date(MONDAY) })).toBeNull();
    });
});

describe('the next run within bounds', () => {
    it('every: the first run is at from, later ones count from the previous run', () => {
        const from = local(2023, 11, 21, 9);
        expect(series({ every: '1h', from }, 3)).toEqual(['2023-11-21 09:00:00', '2023-11-21 10:00:00', '2023-11-21 11:00:00']);
        // A from in the past has no effect.
        expect(series({ every: '1h', from: local(2023, 1, 1) }, 1)).toEqual(['2023-11-20 11:00:00']);
    });

    it('cron: searches from `from`, even years ahead, and stops at until', () => {
        expect(series({ hours: 9, from: '2031-06-01' }, 1)).toEqual(['2031-06-01 09:00:00']);
        expect(series({ hours: '9,17', until: '2023-11-21T17:00' }, 10)).toEqual([
            '2023-11-20 17:00:00',
            '2023-11-21 09:00:00',
            '2023-11-21 17:00:00'
        ]);
    });

    it('both ends are inclusive', () => {
        const at = local(2023, 11, 21, 9);
        expect(series({ hours: 9, from: at, until: at }, 5)).toEqual(['2023-11-21 09:00:00']);
        expect(series({ every: '30m', from: at, until: at + 3_600_000 }, 5)).toEqual([
            '2023-11-21 09:00:00',
            '2023-11-21 09:30:00',
            '2023-11-21 10:00:00'
        ]);
    });

    it('times: null once the count reaches it; previews count their own runs', () => {
        const schedule = parseSchedule({ cron: '0 9 * * Mon', times: 4 });
        expect(nextRunAt(schedule, { after: MONDAY, count: 3 }, env)).not.toBeNull();
        expect(nextRunAt(schedule, { after: MONDAY, count: 4 }, env)).toBeNull();
        expect(series({ cron: '0 9 * * Mon', times: 4 })).toHaveLength(4);
        expect(nextRun({ cron: '0 9 * * Mon', times: 1 }, { after: new Date(MONDAY) })).not.toBeNull();
    });

    it('window: a window cut by until still gets a run inside what is left of it', () => {
        const until = local(2023, 11, 21, 9, 10);
        const mondayNoon = local(2023, 11, 20, 12); // Monday's window has passed
        const latest = nextRunAt(parseSchedule({ between: '09:00-11:00', until }), { after: mondayNoon }, { random: () => 0.999999 });
        expect(wall(latest)).toBe('2023-11-21 09:10:00');
        expect(series({ between: '09:00-11:00', until }, 5, mondayNoon)).toEqual(['2023-11-21 09:00:00']);
    });

    it('window: a window cut by from picks from the part after it', () => {
        const from = local(2023, 11, 21, 10, 30);
        const earliest = nextRunAt(parseSchedule({ between: '09:00-11:00', from }), { after: MONDAY }, env);
        expect(wall(earliest)).toBe('2023-11-21 10:30:00');
        const latest = nextRunAt(parseSchedule({ between: '09:00-11:00', from }), { after: MONDAY }, { random: () => 0.999999 });
        expect(wall(latest)).toBe('2023-11-21 11:00:00');
        // Months ahead: the search starts at from instead of giving up after a week.
        expect(series({ between: '09:00-11:00', from: '2024-06-01' }, 1)).toEqual(['2024-06-01 09:00:00']);
    });

    it('matches is false outside from and until', () => {
        const schedule = parseSchedule({ hours: 9, from: '2023-11-21', until: '2023-11-22' });
        expect(matches(schedule, local(2023, 11, 20, 9))).toBe(false);
        expect(matches(schedule, local(2023, 11, 21, 9))).toBe(true);
        expect(matches(schedule, local(2023, 11, 22, 9))).toBe(true);
        expect(matches(schedule, local(2023, 11, 23, 9))).toBe(false);
        const interval = parseSchedule({ every: '1h', until: '2023-11-22' });
        expect(matches(interval, local(2023, 11, 22, 23))).toBe(true);
        expect(matches(interval, local(2023, 11, 23))).toBe(false);
    });
});
