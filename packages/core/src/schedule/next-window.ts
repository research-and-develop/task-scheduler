import { ErrorCode, ScheduleError } from '../errors.ts';
import { addDays, dayOfWeek, fromWallClock, nextWholeSecond, toWallClock, type CalendarDate } from '../time/calendar.ts';
import { randomInt } from '../time/random.ts';
import type { Schedule, ScheduleCursor, ScheduleEnv } from './types.ts';

type WindowSchedule = Extract<Schedule, { kind: 'window' }>;

/** Today plus a full week: enough to reach the same weekday again after skipping today's window. */
const SEARCH_DAYS = 8;

/**
 * A random whole second inside the first eligible window after `cursor.after`.
 *
 * A window is eligible if its day is allowed, it hasn't fully passed, and it doesn't already
 * contain `cursor.last` (at most one run per window). If the cursor is inside a window, the
 * pick comes from the remaining part. Both ends of the window are inclusive.
 */
export function nextWindow(schedule: WindowSchedule, cursor: ScheduleCursor, env: ScheduleEnv): number {
    let date: CalendarDate = toWallClock(cursor.after);

    for (let i = 0; i < SEARCH_DAYS; i++, date = addDays(date, 1)) {
        if (!schedule.daysOfWeek.includes(dayOfWeek(date))) {
            continue;
        }
        const windowStart = fromWallClock(date, schedule.startSec);
        const windowEnd = fromWallClock(date, schedule.endSec);
        if (cursor.last !== undefined && cursor.last >= windowStart && cursor.last <= windowEnd) {
            continue; // already ran in this window
        }
        const earliest = Math.max(windowStart, nextWholeSecond(cursor.after));
        if (earliest > windowEnd) {
            continue;
        }
        const seconds = Math.floor((windowEnd - earliest) / 1000);
        return earliest + randomInt(env.random, 0, seconds) * 1000;
    }

    throw new ScheduleError(ErrorCode.NO_NEXT_RUN, `no eligible window in the next ${SEARCH_DAYS} days`, 'schedule');
}
