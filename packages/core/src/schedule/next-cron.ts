import { ErrorCode, ScheduleError } from '../errors.ts';
import { addDays, dayOfWeek, fromWallClock, secondsOfDay, toWallClock, type CalendarDate } from '../time/calendar.ts';
import type { Schedule, ScheduleCursor } from './types.ts';

type CronSchedule = Extract<Schedule, { kind: 'cron' }>;

/** How far ahead the search looks before giving up. Unreachable with weekday-only fields; guards future field types. */
export const CRON_HORIZON_DAYS = 366 * 5 + 2;

/** First value in a sorted list that is >= `min`. */
function firstAtLeast(values: readonly number[], min: number): number | undefined {
    for (const value of values) {
        if (value >= min) {
            return value;
        }
    }
    return undefined;
}

/**
 * The earliest wall-clock time of day (in seconds) at or after `fromSec` whose hour, minute
 * and second are all in the schedule, or undefined if the day has none left.
 */
function firstTimeAtOrAfter(schedule: CronSchedule, fromSec: number): number | undefined {
    const fromH = Math.floor(fromSec / 3600);
    const fromM = Math.floor((fromSec % 3600) / 60);
    const fromS = fromSec % 60;
    for (const h of schedule.hours) {
        if (h < fromH) continue;
        for (const m of schedule.minutes) {
            if (h === fromH && m < fromM) continue;
            const s = firstAtLeast(schedule.seconds, h === fromH && m === fromM ? fromS : 0);
            if (s !== undefined) {
                return h * 3600 + m * 60 + s;
            }
        }
    }
    return undefined;
}

/**
 * The first instant strictly after `cursor.after` whose local wall-clock time matches every field.
 *
 * The search walks wall-clock days and times (never instants), so month and year ends need no
 * special handling. A matching wall time is converted to an instant only at the end:
 * - inside a DST gap it lands on the shifted-forward instant (02:30 becomes 03:30);
 * - a repeated time (fall back) resolves to its first occurrence, and any candidate that isn't
 *   after the cursor is skipped, so it runs once.
 */
export function nextCron(schedule: CronSchedule, cursor: ScheduleCursor): number {
    const start = toWallClock(cursor.after);
    let date: CalendarDate = start;
    let fromSec = secondsOfDay(start) + 1;

    for (let day = 0; day <= CRON_HORIZON_DAYS; day++) {
        if (schedule.daysOfWeek.includes(dayOfWeek(date))) {
            for (let sec = firstTimeAtOrAfter(schedule, fromSec); sec !== undefined; sec = firstTimeAtOrAfter(schedule, sec + 1)) {
                const at = fromWallClock(date, sec);
                if (at > cursor.after) {
                    return at;
                }
            }
        }
        date = addDays(date, 1);
        fromSec = 0;
    }

    throw new ScheduleError(
        ErrorCode.NO_NEXT_RUN,
        `no matching time in the next ${CRON_HORIZON_DAYS} days`,
        'schedule'
    );
}
