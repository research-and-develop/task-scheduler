import { dayOfWeek, secondsOfDay, toWallClock } from '../time/calendar.ts';
import { assertNever } from '../util/invariant.ts';
import { withinBounds } from './bounds.ts';
import { cronDayMatches } from './next-cron.ts';
import { isOvernight } from './next-window.ts';
import type { DayOfWeek, Schedule } from './types.ts';

/**
 * Whether an instant is a time the schedule may run at, judged by its local wall-clock reading.
 * - once: exactly the scheduled instant;
 * - interval: always true (it depends on when the previous run finished, not on the clock);
 * - cron: on a whole second whose fields all match;
 * - window: on a whole second inside an allowed day's window. An overnight window's early hours
 *   belong to the day before, the day it started on.
 * Instants shifted by a DST gap (02:30 running at 03:30) don't match their original wall time.
 * Instants before `from` or after `until` never match. `times` isn't checked: that needs the number of
 * runs so far, which an instant doesn't carry.
 */
export function matches(schedule: Schedule, ms: number): boolean {
    if (schedule.kind !== 'once' && !withinBounds(schedule, ms)) return false;
    switch (schedule.kind) {
        case 'once':
            return ms === schedule.at;
        case 'interval':
            return true;
        case 'cron': {
            if (ms % 1000 !== 0) return false;
            const wall = toWallClock(ms);
            return (
                cronDayMatches(schedule, wall) &&
                schedule.hours.includes(wall.hours) &&
                schedule.minutes.includes(wall.minutes) &&
                schedule.seconds.includes(wall.seconds)
            );
        }
        case 'window': {
            if (ms % 1000 !== 0) return false;
            const wall = toWallClock(ms);
            const sec = secondsOfDay(wall);
            const day = dayOfWeek(wall);
            if (!isOvernight(schedule)) {
                return schedule.daysOfWeek.includes(day) && sec >= schedule.startSec && sec <= schedule.endSec;
            }
            const startedYesterday = schedule.daysOfWeek.includes(((day + 6) % 7) as DayOfWeek);
            return (sec >= schedule.startSec && schedule.daysOfWeek.includes(day)) || (sec <= schedule.endSec && startedYesterday);
        }
        default:
            return assertNever(schedule, 'Unknown schedule kind');
    }
}
