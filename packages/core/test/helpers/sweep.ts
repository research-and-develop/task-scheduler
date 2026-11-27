import { expect } from 'vitest';
import { matches } from '../../src/schedule/matches.ts';
import { nextRunAt } from '../../src/schedule/next-run.ts';
import { parseSchedule } from '../../src/schedule/parse.ts';
import type { ScheduleInput } from '../../src/schedule/types.ts';
import { seededRandom } from '../../src/testing.ts';

export const SWEEP_SCHEDULES: readonly ScheduleInput[] = [
    { seconds: '*' },
    { minutes: '*/15' },
    { hours: '9,17', days: 'weekdays' },
    { days: 'Sun', hours: 23, minutes: 59, seconds: 59 },
    { hours: 0 },
    { hours: 2, minutes: 30 }, // falls into DST gaps in some zones
    { hours: 1, minutes: 30 }, // repeated during fall-back in some zones
    { between: '09:00-11:00', days: 'Mon,Wed' },
    { between: '01:00-03:00' },
    { between: '00:00-23:59:59' },
    { between: '22:00-02:00', days: 'Fri' }, // crosses midnight
    { daysOfMonth: 31, hours: 6 }, // skips short months
    { daysOfMonth: '1-7', days: 'Mon', hours: 9 }, // first Monday of the month
    { months: 'Mar,Oct', daysOfMonth: '25-31', days: 'Sun', hours: 2, minutes: 30 }, // EU DST Sundays
    { daysOfMonth: 29, months: 'Feb', hours: 12 }, // leap days only
    { cron: '0 */20 8-18 * * Mon-Fri' },
    { daysOfMonth: 'L', hours: 18 }, // the last day of the month
    { days: 'Fri', nth: 'last', hours: 17 },
    { cron: '0 30 2 * * SUN#2' } // the US spring-forward Sunday, inside its gap
];

const HOUR = 3_600_000;
/** Brute-force checks cover gaps up to ~2.5 days at minute steps; longer gaps are skipped to keep the sweep fast. */
const MAX_BRUTE_FORCE_STEPS = 3_600;

const YEAR = 366 * 24 * HOUR;

/**
 * The hours in which the local UTC offset changes (DST transitions), found once per sweep. Checking each
 * cursor by stepping hour by hour to its result cost minutes for schedules that run once every few years.
 */
function transitionsBetween(from: number, to: number): number[] {
    const found: number[] = [];
    let offset = new Date(from).getTimezoneOffset();
    for (let t = from; t <= to; t += HOUR) {
        const next = new Date(t).getTimezoneOffset();
        if (next !== offset) found.push(t);
        offset = next;
    }
    return found;
}

/** Whether any transition lies in [a, b]. `transitions` is sorted. */
function anyBetween(transitions: readonly number[], a: number, b: number): boolean {
    let low = 0;
    let high = transitions.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if ((transitions[mid] ?? 0) < a) low = mid + 1;
        else high = mid;
    }
    return low < transitions.length && (transitions[low] ?? 0) <= b + HOUR;
}

/** Earliest instant in (after, limit] that `matches` the schedule, stepping by `step` ms. */
function bruteForceFirstMatch(schedule: ReturnType<typeof parseSchedule>, after: number, limit: number, step: number): number | null {
    for (let t = Math.floor(after / step) * step + step; t <= limit; t += step) {
        if (matches(schedule, t)) return t;
    }
    return null;
}

type WindowSchedule = Extract<ReturnType<typeof parseSchedule>, { kind: 'window' }>;

/**
 * Asks a window for its next run after it ran at `at` (`last = at`, as the planner does) and checks the
 * answer comes from a later window: two runs in different windows are at least a day minus the
 * window's length apart.
 */
function checkOncePerWindow(schedule: WindowSchedule, at: number, random: () => number, near: (a: number, b: number) => boolean): void {
    const again = nextRunAt(schedule, Object.freeze({ after: at, last: at }), { random }) as number;
    expect(again).toBeGreaterThan(at);
    if (near(at, again)) return;
    const lengthSec = (schedule.endSec - schedule.startSec + 86_400) % 86_400;
    expect(matches(schedule, again)).toBe(true);
    expect(again - at, `ran twice in one window: ${new Date(at).toString()}`).toBeGreaterThanOrEqual((86_400 - lengthSec) * 1000);
}

/**
 * Sweeps many cursor positions over [from, to] and checks, for every schedule:
 * the search terminates, returns an instant strictly after the cursor, that instant fits the
 * schedule, no matching instant was skipped (sampled brute force), and inputs are untouched.
 * Windows are also asked again with `last` set, to check they run once per window.
 * Near DST transitions the fit and no-skip checks are relaxed: shifted gap times and the
 * deliberate single run of a repeated time are expected there.
 */
export function sweep(from: number, to: number, stride: number): { checks: number } {
    const random = seededRandom(99);
    // Results can lie up to the cron search horizon (about 5 years) past the last cursor.
    const transitions = transitionsBetween(from - YEAR, to + 6 * YEAR);
    let checks = 0;
    for (const input of SWEEP_SCHEDULES) {
        const schedule = parseSchedule(input);
        const frozen = JSON.stringify(schedule);
        let sample = 0;
        for (let after = from; after <= to; after += stride, sample++) {
            const cursor = Object.freeze({ after });
            const result = nextRunAt(schedule, cursor, { random });
            expect(result, `${JSON.stringify(input)} after ${new Date(after).toISOString()}`).not.toBeNull();
            const at = result as number;
            expect(at).toBeGreaterThan(after);

            const near = (a: number, b: number) => anyBetween(transitions, a - 3 * HOUR, b + 3 * HOUR);
            const nearTransition = near(after, at);
            if (schedule.kind === 'window') checkOncePerWindow(schedule, at, random, near);
            if (!nearTransition) {
                expect(matches(schedule, at), `${JSON.stringify(input)} gave ${new Date(at).toString()}`).toBe(true);
                if (schedule.kind === 'cron' && sample % 50 === 0) {
                    const step = schedule.seconds.length === 1 && schedule.seconds[0] === 0 ? 60_000 : 1000;
                    if ((at - after) / step <= MAX_BRUTE_FORCE_STEPS) {
                        expect(bruteForceFirstMatch(schedule, after, at, step)).toBe(at);
                    }
                }
            }
            checks++;
        }
        expect(JSON.stringify(schedule)).toBe(frozen);
    }
    return { checks };
}
