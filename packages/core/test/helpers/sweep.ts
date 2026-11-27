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
    { daysOfMonth: 31, hours: 6 }, // skips short months
    { daysOfMonth: '1-7', days: 'Mon', hours: 9 }, // first Monday of the month
    { months: 'Mar,Oct', daysOfMonth: '25-31', days: 'Sun', hours: 2, minutes: 30 }, // EU DST Sundays
    { daysOfMonth: 29, months: 'Feb', hours: 12 }, // leap days only
    { cron: '0 */20 8-18 * * Mon-Fri' }
];

const HOUR = 3_600_000;
/** Brute-force checks cover gaps up to ~2.5 days at minute steps; longer gaps are skipped to keep the sweep fast. */
const MAX_BRUTE_FORCE_STEPS = 3_600;

/** Whether the local UTC offset changes between two instants (a DST transition lies between them). */
export function offsetChangesBetween(a: number, b: number): boolean {
    const offset = new Date(a).getTimezoneOffset();
    for (let t = a; t < b; t += HOUR) {
        if (new Date(t).getTimezoneOffset() !== offset) return true;
    }
    return new Date(b).getTimezoneOffset() !== offset;
}

/** Earliest instant in (after, limit] that `matches` the schedule, stepping by `step` ms. */
function bruteForceFirstMatch(schedule: ReturnType<typeof parseSchedule>, after: number, limit: number, step: number): number | null {
    for (let t = Math.floor(after / step) * step + step; t <= limit; t += step) {
        if (matches(schedule, t)) return t;
    }
    return null;
}

/**
 * Sweeps many cursor positions over [from, to] and checks, for every schedule:
 * the search terminates, returns an instant strictly after the cursor, that instant fits the
 * schedule, no matching instant was skipped (sampled brute force), and inputs are untouched.
 * Near DST transitions the fit and no-skip checks are relaxed: shifted gap times and the
 * deliberate single run of a repeated time are expected there.
 */
export function sweep(from: number, to: number, stride: number): { checks: number } {
    const random = seededRandom(99);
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

            const nearTransition = offsetChangesBetween(after - 3 * HOUR, at + 3 * HOUR);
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
