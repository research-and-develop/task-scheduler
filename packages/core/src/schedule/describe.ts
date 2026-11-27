import { secondsOfDay, toWallClock } from '../time/calendar.ts';
import { assertNever } from '../util/invariant.ts';
import { CRON_RANGES, type CronSchedule } from './cron-fields.ts';
import { describeCronDays, describeDaysOfWeek, isAll, joinWords, listOf } from './describe-days.ts';
import { isOvernight } from './next-window.ts';
import { parseSchedule } from './parse.ts';
import type { Schedule, ScheduleInput } from './types.ts';

const UNITS: readonly (readonly [number, string])[] = [
    [604_800_000, 'week'],
    [86_400_000, 'day'],
    [3_600_000, 'hour'],
    [60_000, 'minute'],
    [1000, 'second'],
    [1, 'millisecond']
];
/** Up to this many times of day are listed one by one ("at 09:00 and 17:00"). */
const MAX_LISTED_TIMES = 6;
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LAST_SECOND_OF_DAY = 86_399;

const pad = (n: number) => String(n).padStart(2, '0');

function timeOfDay(sec: number, withSeconds: boolean): string {
    const hm = `${pad(Math.floor(sec / 3600))}:${pad(Math.floor(sec / 60) % 60)}`;
    return withSeconds ? `${hm}:${pad(sec % 60)}` : hm;
}

/** The step of an evenly spaced list that starts at `min` and covers the whole range (`*\/15`), else undefined. */
function stepOf(values: readonly number[], min: number, max: number): number | undefined {
    const [first, second] = values;
    if (first !== min || second === undefined) return undefined;
    const step = second - first;
    const even = values.every((value, i) => value === min + i * step);
    return even && (values.at(-1) ?? 0) + step > max ? step : undefined;
}

function every(ms: number): string {
    const [size, unit] = UNITS.find(([size]) => ms % size === 0) ?? [1, 'millisecond'];
    const n = ms / size;
    return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`;
}

/** The time-of-day part, and whether it is a plain list of times ("at 09:00 and 17:00"). */
function cronTimes(s: CronSchedule): { text: string; listed: boolean } {
    const count = s.hours.length * s.minutes.length * s.seconds.length;
    if (count <= MAX_LISTED_TIMES) {
        const withSeconds = s.seconds.some(sec => sec !== 0);
        const times = s.hours.flatMap(h => s.minutes.flatMap(m => s.seconds.map(sec => timeOfDay(h * 3600 + m * 60 + sec, withSeconds))));
        return { text: `at ${joinWords(times)}`, listed: true };
    }
    const parts: string[] = [];
    const field = (values: readonly number[], key: 'seconds' | 'minutes', unit: string) => {
        const range = CRON_RANGES[key];
        const step = stepOf(values, range.min, range.max);
        if (isAll(values, range)) {
            if (parts.length === 0) parts.push(`every ${unit}`);
        } else if (step !== undefined) {
            parts.push(`every ${step} ${unit}s`);
        } else if (!(values.length === 1 && values[0] === 0 && parts.length === 0)) {
            parts.push(`at ${unit} ${listOf(values)}`);
        }
    };
    field(s.seconds, 'seconds', 'second');
    field(s.minutes, 'minutes', 'minute');
    // Seconds and minutes are both just 0, so the schedule fires once in each listed hour.
    const onTheHour = parts.length === 0;
    const hourStep = stepOf(s.hours, 0, 23);
    const [firstHour = 0] = s.hours;
    const lastHour = s.hours.at(-1) ?? 0;
    if (isAll(s.hours, CRON_RANGES.hours)) {
        const last = parts.length - 1;
        if (last < 0) parts.push('every hour');
        else if (parts[last]?.startsWith('at minute')) parts[last] += ' of every hour';
    } else if (hourStep !== undefined) {
        parts.push(`every ${hourStep} hours`);
    } else if (s.hours.length > 1 && lastHour - firstHour === s.hours.length - 1) {
        parts.push(
            onTheHour
                ? `every hour from ${timeOfDay(firstHour * 3600, false)} to ${timeOfDay(lastHour * 3600, false)}`
                : `between ${timeOfDay(firstHour * 3600, false)} and ${timeOfDay(lastHour * 3600 + 3599, false)}`
        );
    } else {
        parts.push(`${onTheHour ? 'at minute 0 ' : ''}during hour ${listOf(s.hours)}`);
    }
    return { text: parts.join(', '), listed: false };
}

function describeCron(s: CronSchedule): string {
    const times = cronTimes(s);
    return [times.text, describeCronDays(s, times.listed)].filter(Boolean).join(' ');
}

/** "1 Dec 2026", plus the time unless it is midnight: "1 Dec 2026 09:00". */
function dateText(ms: number): string {
    const w = toWallClock(ms);
    const sec = secondsOfDay(w);
    const date = `${w.day} ${MONTHS_SHORT[w.month] ?? ''} ${w.year}`;
    return sec === 0 ? date : `${date} ${timeOfDay(sec, w.seconds !== 0)}`;
}

/** ", from 1 Dec 2026 09:00, until the end of 24 Dec 2026, 4 times": the bounds, or '' without any. */
function describeBounds(schedule: Exclude<Schedule, { kind: 'once' }>): string {
    const parts: string[] = [];
    if (schedule.from !== undefined) parts.push(`from ${dateText(schedule.from)}`);
    if (schedule.until !== undefined) {
        const w = toWallClock(schedule.until);
        const endOfDay = secondsOfDay(w) === LAST_SECOND_OF_DAY;
        parts.push(endOfDay ? `until the end of ${w.day} ${MONTHS_SHORT[w.month] ?? ''} ${w.year}` : `until ${dateText(schedule.until)}`);
    }
    if (schedule.times !== undefined) parts.push(schedule.times === 1 ? 'once' : `${schedule.times} times`);
    return parts.map(part => `, ${part}`).join('');
}

/**
 * A short English description of a schedule, for listings and logs:
 * `describeSchedule({ every: '5m' })` is "every 5 minutes", `describeSchedule({ hours: 9, days: 'weekdays' })` is "at 09:00 on weekdays".
 * Bounds come last: "every hour, from 1 Dec 2026 09:00, until the end of 24 Dec 2026".
 * Times are local wall-clock times. Throws `ScheduleError` for an invalid schedule.
 */
export function describeSchedule(input: ScheduleInput): string {
    const schedule: Schedule = parseSchedule(input);
    return schedule.kind === 'once' ? describeKind(schedule) : describeKind(schedule) + describeBounds(schedule);
}

function describeKind(schedule: Schedule): string {
    switch (schedule.kind) {
        case 'once': {
            const w = toWallClock(schedule.at);
            return `once at ${w.year}-${pad(w.month + 1)}-${pad(w.day)} ${timeOfDay(w.hours * 3600 + w.minutes * 60 + w.seconds, true)}`;
        }
        case 'interval':
            return every(schedule.everyMs);
        case 'window': {
            const withSeconds = schedule.startSec % 60 !== 0 || schedule.endSec % 60 !== 0;
            const nextDay = isOvernight(schedule) ? ' the next day' : '';
            const window = `between ${timeOfDay(schedule.startSec, withSeconds)} and ${timeOfDay(schedule.endSec, withSeconds)}${nextDay}`;
            const days = describeDaysOfWeek(schedule.daysOfWeek);
            if (days === '') return `once a day ${window}`;
            return nextDay === '' ? `once ${window} ${days}` : `once ${window}, starting ${days}`;
        }
        case 'cron':
            return describeCron(schedule);
        default:
            return assertNever(schedule, 'Unknown schedule kind');
    }
}
