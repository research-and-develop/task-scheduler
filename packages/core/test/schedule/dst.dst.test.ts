/**
 * Runs once per zone in the DST Vitest projects (see vitest.config.ts), never in the UTC project.
 *
 * Rules under test:
 * - a wall-clock time that doesn't exist (spring forward) runs at the shifted-forward instant, once;
 * - a time that occurs twice (fall back) runs once, at its first occurrence;
 * - `every` intervals are elapsed milliseconds and ignore DST.
 */
import { describe, expect, it } from 'vitest';
import { firstMissed } from '../../src/schedule/missed.ts';
import { nextRunAt } from '../../src/schedule/next-run.ts';
import { parseSchedule } from '../../src/schedule/parse.ts';
import { local, wall } from '../helpers/local.ts';
import { sweep } from '../helpers/sweep.ts';

interface ZoneCase {
    /** Proves the zone is really applied: [local time that doesn't exist, the hour it shifts to]. */
    guard: { date: [number, number, number, number, number]; shiftedHour: number };
    spring?: { day: [number, number, number]; missing: [number, number]; runsAt: string };
    fall?: { day: [number, number, number]; repeated: [number, number]; gapMs: number };
}

const ZONES: Record<string, ZoneCase> = {
    'America/New_York': {
        guard: { date: [2024, 3, 10, 2, 30], shiftedHour: 3 },
        spring: { day: [2024, 3, 10], missing: [2, 30], runsAt: '2024-03-10 03:30:00' },
        fall: { day: [2024, 11, 3], repeated: [1, 30], gapMs: 3_600_000 }
    },
    'Australia/Sydney': {
        guard: { date: [2024, 10, 6, 2, 30], shiftedHour: 3 },
        spring: { day: [2024, 10, 6], missing: [2, 30], runsAt: '2024-10-06 03:30:00' },
        fall: { day: [2024, 4, 7], repeated: [2, 30], gapMs: 3_600_000 }
    },
    'Australia/Lord_Howe': {
        // 30-minute DST: 02:00 jumps to 02:30; in April 02:00 falls back to 01:30.
        guard: { date: [2024, 10, 6, 2, 15], shiftedHour: 2 },
        spring: { day: [2024, 10, 6], missing: [2, 15], runsAt: '2024-10-06 02:45:00' },
        fall: { day: [2024, 4, 7], repeated: [1, 45], gapMs: 1_800_000 }
    },
    'Asia/Kolkata': {
        // No DST; +05:30. The guard checks the offset instead.
        guard: { date: [2024, 1, 1, 0, 0], shiftedHour: 0 }
    }
};

const zone = process.env.TZ ?? '';
const config = ZONES[zone];
const env = { random: () => 0 };

/** Registers the test only where it applies, so zones without DST report no skipped tests. */
const itIf = (applies: boolean) => (applies ? it : (() => {}) as unknown as typeof it);

describe(`DST behaviour in ${zone}`, () => {
    it('runs in the expected time zone', () => {
        expect(config, `no DST cases for TZ=${zone}`).toBeDefined();
        const { date, shiftedHour } = config!.guard;
        expect(new Date(date[0], date[1] - 1, date[2], date[3], date[4]).getHours()).toBe(shiftedHour);
        if (zone === 'Asia/Kolkata') {
            expect(new Date(2024, 0, 1).getTimezoneOffset()).toBe(-330);
        }
    });

    const spring = config?.spring;
    itIf(spring !== undefined)('a daily time inside the spring-forward gap runs once, shifted forward', () => {
        const [y, m, d] = spring!.day;
        const [h, mi] = spring!.missing;
        const schedule = parseSchedule({ hours: h, minutes: mi });
        const first = nextRunAt(schedule, { after: local(y, m, d, 0) }, env)!;
        expect(wall(first)).toBe(spring!.runsAt);
        const second = nextRunAt(schedule, { after: first }, env)!;
        expect(wall(second)).toBe(wall(local(y, m, d + 1, h, mi)));
    });

    itIf(spring !== undefined)('a yearly date-and-time inside the gap runs shifted forward, then a year later', () => {
        const [y, m, d] = spring!.day;
        const [h, mi] = spring!.missing;
        const schedule = parseSchedule({ months: m, daysOfMonth: d, hours: h, minutes: mi });
        const first = nextRunAt(schedule, { after: local(y, 1, 1) }, env)!;
        expect(wall(first)).toBe(spring!.runsAt);
        const second = nextRunAt(schedule, { after: first }, env)!;
        expect(wall(second)?.slice(0, 10)).toBe(`${y + 1}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
    });

    itIf(spring !== undefined)('the nth Sunday that is the spring-forward day runs shifted forward, once', () => {
        const [y, m, d] = spring!.day;
        const [h, mi] = spring!.missing;
        const schedule = parseSchedule({ days: 'Sun', nth: Math.ceil(d / 7) as 1 | 2 | 3 | 4 | 5, months: m, hours: h, minutes: mi });
        const first = nextRunAt(schedule, { after: local(y, 1, 1) }, env)!;
        expect(wall(first)).toBe(spring!.runsAt);
        expect(nextRunAt(schedule, { after: first }, env)! - first).toBeGreaterThan(300 * 86_400_000);
    });

    it('L in February is the 29th in a leap year and the 28th otherwise', () => {
        const schedule = parseSchedule({ daysOfMonth: 'L', months: 'Feb', hours: 1, minutes: 30 });
        const first = nextRunAt(schedule, { after: local(2024, 1, 1) }, env)!;
        expect(wall(first)).toBe('2024-02-29 01:30:00');
        expect(wall(nextRunAt(schedule, { after: first }, env))).toBe('2025-02-28 01:30:00');
    });

    itIf(spring !== undefined)('every-minute runs through the gap without duplicates', () => {
        const [y, m, d] = spring!.day;
        const schedule = parseSchedule({ minutes: '*' });
        let at = local(y, m, d, 0);
        const seen = new Set<number>();
        for (let i = 0; i < 6 * 60; i++) {
            const next = nextRunAt(schedule, { after: at }, env)!;
            expect(next).toBeGreaterThan(at);
            expect(seen.has(next)).toBe(false);
            seen.add(next);
            at = next;
        }
    });

    const fall = config?.fall;
    itIf(fall !== undefined)('a repeated time runs once, at its first occurrence', () => {
        const [y, m, d] = fall!.day;
        const [h, mi] = fall!.repeated;
        const schedule = parseSchedule({ hours: h, minutes: mi });
        const first = nextRunAt(schedule, { after: local(y, m, d, 0) }, env)!;
        expect(wall(first)).toBe(wall(local(y, m, d, h, mi)));
        // The same wall time comes round again gapMs later; it must not run twice.
        const second = nextRunAt(schedule, { after: first }, env)!;
        expect(second - first).toBeGreaterThan(fall!.gapMs);
        expect(wall(second)).toBe(wall(local(y, m, d + 1, h, mi)));
        // Starting inside the second pass of the repeated hour also skips to tomorrow.
        const insideSecondPass = first + fall!.gapMs - 60_000;
        expect(wall(nextRunAt(schedule, { after: insideSecondPass }, env))).toBe(wall(local(y, m, d + 1, h, mi)));
    });

    itIf(spring !== undefined)('a daily time inside the spring-forward gap is missed once, at the shifted instant', () => {
        const [y, m, d] = spring!.day;
        const [h, mi] = spring!.missing;
        const schedule = parseSchedule({ hours: h, minutes: mi });
        const cursor = { after: local(y, m, d - 1, 12) };
        expect(wall(firstMissed(schedule, cursor, local(y, m, d, 12), env))).toBe(spring!.runsAt);
        expect(firstMissed(schedule, cursor, local(y, m, d, 1), env)).toBeNull();
    });

    itIf(fall !== undefined)('a repeated time that already ran is not missed again in its second pass', () => {
        const [y, m, d] = fall!.day;
        const [h, mi] = fall!.repeated;
        const schedule = parseSchedule({ hours: h, minutes: mi });
        const first = local(y, m, d, h, mi);
        expect(firstMissed(schedule, { after: first, last: first }, first + fall!.gapMs + 60_000, env)).toBeNull();
        expect(wall(firstMissed(schedule, { after: local(y, m, d, 0) }, first + fall!.gapMs, env))).toBe(wall(first));
    });

    it('intervals ignore DST: always exactly the elapsed time', () => {
        const schedule = parseSchedule({ every: '1h' });
        for (let after = local(2024, 1, 1); after < local(2024, 12, 31); after += 86_400_000 * 3 + 12_345) {
            expect(nextRunAt(schedule, { after }, env)! - after).toBe(3_600_000);
        }
    });

    it('windows on transition days stay inside the window and move forward', () => {
        const days = [spring?.day, fall?.day].filter(Boolean) as [number, number, number][];
        const schedule = parseSchedule({ between: '01:00-04:00' });
        for (const [y, m, d] of days) {
            for (let hour = 0; hour < 24; hour++) {
                const after = local(y, m, d, hour);
                const at = nextRunAt(schedule, { after }, { random: () => 0.5 })!;
                expect(at).toBeGreaterThan(after);
                expect(at - after).toBeLessThan(2 * 86_400_000);
            }
        }
    });

    const changes = [
        ...(spring === undefined ? [] : [{ name: 'spring-forward', day: spring.day, sign: -1 }]),
        ...(fall === undefined ? [] : [{ name: 'fall-back', day: fall.day, sign: 1 }])
    ];
    for (const change of changes) {
        it(`an overnight window across the ${change.name} change is that much shorter or longer`, () => {
            const [y, m, d] = change.day;
            const schedule = parseSchedule({ between: '22:00-04:00' });
            const after = local(y, m, d - 1, 12);
            const first = nextRunAt(schedule, { after }, { random: () => 0 })!;
            const last = nextRunAt(schedule, { after }, { random: () => 0.999999 })!;
            expect(wall(first)).toBe(wall(local(y, m, d - 1, 22)));
            expect(wall(last)).toBe(wall(local(y, m, d, 4)));
            expect(last - first).toBe(6 * 3_600_000 + change.sign * fall!.gapMs);
            // Once per window: after a run in the early hours, the next one is the following night.
            const again = nextRunAt(schedule, { after: last, last }, { random: () => 0 })!;
            expect(wall(again)).toBe(wall(local(y, m, d, 22)));
        });
    }

    itIf(spring !== undefined)('a from inside the spring-forward gap moves forward with it', () => {
        const [y, m, d] = spring!.day;
        const [h, mi] = spring!.missing;
        const pad = (n: number) => String(n).padStart(2, '0');
        const from = `${y}-${pad(m)}-${pad(d)}T${pad(h)}:${pad(mi)}`;
        const interval = parseSchedule({ every: '1h', from });
        expect(interval.kind === 'interval' && wall(interval.from!)).toBe(spring!.runsAt);
        expect(wall(nextRunAt(interval, { after: local(y, m, d - 1) }, env))).toBe(spring!.runsAt);
        // A quarter-hour cron starts at the shifted instant too: 03:30 (02:45 in Lord Howe) is on a quarter hour.
        const cron = parseSchedule({ minutes: '*/15', from });
        expect(wall(nextRunAt(cron, { after: local(y, m, d - 1) }, env))).toBe(spring!.runsAt);
    });

    it('date-only from and until are local midnight and the end of the local day, also on DST change days', () => {
        const days = [spring?.day, fall?.day, [2024, 1, 15]].filter(Boolean) as [number, number, number][];
        for (const [y, m, d] of days) {
            const date = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            const schedule = parseSchedule({ every: '1h', from: date, until: date });
            if (schedule.kind !== 'interval') throw new Error('expected an interval');
            expect(wall(schedule.from!)).toBe(`${date} 00:00:00`);
            expect(schedule.until! + 1).toBe(local(y, m, d + 1));
            expect(wall(schedule.until!)).toBe(`${date} 23:59:59`);
            // Whole-second kinds end at 23:59:59.000.
            const cron = parseSchedule({ minutes: '*', until: date });
            expect(cron.kind === 'cron' && cron.until).toBe(local(y, m, d + 1) - 1000);
        }
    });

    it('sweep over 2024: terminates, moves forward, fits, skips nothing', { timeout: 30_000 }, () => {
        const stride = (5 * 3600 + 7 * 60 + 11) * 1000 + 7;
        expect(sweep(local(2024, 1, 1), local(2024, 12, 31), stride).checks).toBeGreaterThan(10_000);
    });
});
