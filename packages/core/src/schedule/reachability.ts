import { ErrorCode, ScheduleError } from '../errors.ts';
import { addDays, type CalendarDate } from '../time/calendar.ts';
import { cronDayMatches, CRON_HORIZON_DAYS, type CronDays } from './next-cron.ts';

/** The Gregorian weekday-and-leap-year pattern repeats every 28 years (1901-2099). */
const CYCLE_START: CalendarDate = { year: 2024, month: 0, day: 1 };
/** 2024-01-01 to 2051-12-31. */
const CYCLE_DAYS = 10_227;
const DAYS_PER_YEAR = 365.25;

function invalid(path: string, message: string): never {
    throw new ScheduleError(ErrorCode.INVALID_SCHEDULE, message, path);
}

/**
 * Whether the day fields can be skipped: every weekday is allowed and some listed day exists in every
 * month (1-28 or -28 to -1), so every allowed month has a match and the longest gap is under a year.
 */
function surelyReachable(fields: CronDays): boolean {
    return fields.daysOfWeek.length === 7 && fields.daysOfMonth.some(day => day >= -28 && day <= 28);
}

/**
 * Rejects day fields that never match, or match so rarely that the search for the next run
 * (`CRON_HORIZON_DAYS` ahead) could miss them: February 29 on a Monday, or the 5th Monday of February,
 * comes round once in 28 years.
 *
 * Scans one 28-year cycle day by day (10,227 days), unless `surelyReachable` says it needn't.
 */
export function checkReachable(fields: CronDays, path: string): void {
    if (surelyReachable(fields)) return;
    let first = -1;
    let previous = -1;
    let longestGap = 0;
    let date = CYCLE_START;
    for (let index = 0; index < CYCLE_DAYS; index++, date = addDays(date, 1)) {
        if (!cronDayMatches(fields, date)) continue;
        if (first < 0) first = index;
        if (previous >= 0) longestGap = Math.max(longestGap, index - previous);
        previous = index;
    }
    if (first < 0) {
        const days = fields.daysOfMonth.map(day => (day === -1 ? 'L' : day < 0 ? `L-${-day - 1}` : String(day)));
        invalid(`${path}.daysOfMonth`, `day ${days.join(',')} never occurs in month ${fields.months.join(',')}`);
    }
    // The gap from the last match of this cycle round to the first of the next.
    longestGap = Math.max(longestGap, first + CYCLE_DAYS - previous);
    if (longestGap > CRON_HORIZON_DAYS) {
        const years = Math.round((longestGap / DAYS_PER_YEAR) * 10) / 10;
        invalid(
            path,
            `this date comes round only once every ${years} years at worst, but the next run is looked for ` +
                `${Math.floor(CRON_HORIZON_DAYS / DAYS_PER_YEAR)} years ahead; drop "days" or "nth", or pick another date`
        );
    }
}
