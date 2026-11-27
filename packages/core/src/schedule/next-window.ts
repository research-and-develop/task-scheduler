import { ErrorCode, ScheduleError } from '../errors.ts';
import { addDays, dayOfWeek, fromWallClock, nextWholeSecond, toWallClock, type CalendarDate } from '../time/calendar.ts';
import { randomInt } from '../time/random.ts';
import type { Schedule, ScheduleCursor, ScheduleEnv } from './types.ts';

type WindowSchedule = Extract<Schedule, { kind: 'window' }>;

/**
 * Yesterday (an overnight window that started then may still be open), today, and a full week after:
 * enough to reach the same weekday again after skipping today's window.
 */
const SEARCH_DAYS = 9;

/** Whether the window ends on the day after it starts (`'22:00-02:00'`). */
export const isOvernight = (schedule: WindowSchedule): boolean => schedule.endSec < schedule.startSec;

/**
 * A random whole second inside the first eligible window after `cursor.after`.
 *
 * A window is eligible if its start day is allowed, it hasn't fully passed, and it doesn't already
 * contain `cursor.last` (at most one run per window). If the cursor is inside a window, the
 * pick comes from the remaining part. Both ends of the window are inclusive. An overnight window
 * belongs to the day it starts on and ends on the next day.
 *
 * A window cut by `from` or `until` is clamped before the pick, so it still gets a run inside the
 * part that's left. Returns null once windows start after `until`.
 */
export function nextWindow(schedule: WindowSchedule, cursor: ScheduleCursor, env: ScheduleEnv): number | null {
    const overnight = isOvernight(schedule);
    let date: CalendarDate = addDays(toWallClock(cursor.after), -1);

    for (let i = 0; i < SEARCH_DAYS; i++, date = addDays(date, 1)) {
        if (!schedule.daysOfWeek.includes(dayOfWeek(date))) {
            continue;
        }
        const windowStart = fromWallClock(date, schedule.startSec);
        const windowEnd = fromWallClock(overnight ? addDays(date, 1) : date, schedule.endSec);
        if (schedule.until !== undefined && windowStart > schedule.until) {
            return null;
        }
        if (cursor.last !== undefined && cursor.last >= windowStart && cursor.last <= windowEnd) {
            continue; // already ran in this window
        }
        const earliest = Math.max(windowStart, nextWholeSecond(cursor.after), schedule.from ?? -Infinity);
        const latest = Math.min(windowEnd, schedule.until ?? Infinity);
        if (earliest > latest) {
            continue;
        }
        const seconds = Math.floor((latest - earliest) / 1000);
        return earliest + randomInt(env.random, 0, seconds) * 1000;
    }

    throw new ScheduleError(ErrorCode.NO_NEXT_RUN, `no eligible window in the next ${SEARCH_DAYS - 1} days`, 'schedule');
}
