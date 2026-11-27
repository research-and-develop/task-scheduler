import { toWallClock } from '../time/calendar.ts';
import { assertNever } from '../util/invariant.ts';
import { CRON_RANGES, type CronSchedule } from './cron-fields.ts';
import { parseSchedule } from './parse.ts';
import type { Schedule, ScheduleInput } from './types.ts';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
];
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

const pad = (n: number) => String(n).padStart(2, '0');

function timeOfDay(sec: number, withSeconds: boolean): string {
    const hm = `${pad(Math.floor(sec / 3600))}:${pad(Math.floor(sec / 60) % 60)}`;
    return withSeconds ? `${hm}:${pad(sec % 60)}` : hm;
}

/** "a", "a and b", "a, b and c" (or "or"). */
function joinWords(items: readonly string[], word = 'and'): string {
    return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} ${word} ${items.at(-1)}`;
}

/** Sorted values as words, with runs of three or more written as "a to b". */
function listOf(values: readonly number[], name: (value: number) => string = String, word = 'and'): string {
    const words: string[] = [];
    for (let i = 0; i < values.length; ) {
        let j = i;
        while (j + 1 < values.length && values[j + 1] === (values[j] ?? 0) + 1) j++;
        const from = values[i] ?? 0;
        const to = values[j] ?? 0;
        if (j - i >= 2) {
            words.push(`${name(from)} to ${name(to)}`);
        } else {
            words.push(...values.slice(i, j + 1).map(name));
        }
        i = j + 1;
    }
    return joinWords(words, word);
}

/** The step of an evenly spaced list that starts at `min` and covers the whole range (`*\/15`), else undefined. */
function stepOf(values: readonly number[], min: number, max: number): number | undefined {
    const [first, second] = values;
    if (first !== min || second === undefined) return undefined;
    const step = second - first;
    const even = values.every((value, i) => value === min + i * step);
    return even && (values.at(-1) ?? 0) + step > max ? step : undefined;
}

const isAll = (values: readonly number[], range: { min: number; max: number }) =>
    values.length === range.max - range.min + 1;

function every(ms: number): string {
    const [size, unit] = UNITS.find(([size]) => ms % size === 0) ?? [1, 'millisecond'];
    const n = ms / size;
    return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`;
}

const dayName = (day: number) => DAY_NAMES[day] ?? '';

/** "if it is a Monday or Friday": the weekday condition when day-of-month is restricted too. */
function weekdayCondition(days: readonly number[]): string {
    const noun =
        days.join() === '1,2,3,4,5' ? 'a weekday'
        : days.join() === '0,6' ? 'a weekend day'
        : `a ${listOf(days, dayName, 'or')}`;
    return `if it is ${noun}`;
}

function daysOfWeek(days: readonly number[]): string {
    if (days.length === 7) return '';
    if (days.join() === '1,2,3,4,5') return 'on weekdays';
    if (days.join() === '0,6') return 'on weekends';
    return `on ${listOf(days, dayName)}`;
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
    const weekdays = daysOfWeek(s.daysOfWeek);
    const monthDays = isAll(s.daysOfMonth, CRON_RANGES.daysOfMonth) ? '' : `on day ${listOf(s.daysOfMonth)} of the month`;
    const months = isAll(s.months, CRON_RANGES.months) ? '' : `in ${listOf(s.months, month => MONTH_NAMES[month - 1] ?? '')}`;
    const times = cronTimes(s);
    const days =
        weekdays !== '' && monthDays !== ''
            ? `${monthDays}, ${weekdayCondition(s.daysOfWeek)}`
            : weekdays || monthDays || (times.listed && months === '' ? 'every day' : '');
    return [times.text, days, months].filter(Boolean).join(' ');
}

/**
 * A short English description of a schedule, for listings and logs:
 * `describeSchedule({ every: '5m' })` is "every 5 minutes", `describeSchedule({ hours: 9, days: 'weekdays' })` is "at 09:00 on weekdays".
 * Times are local wall-clock times. Throws `ScheduleError` for an invalid schedule.
 */
export function describeSchedule(input: ScheduleInput): string {
    const schedule: Schedule = parseSchedule(input);
    switch (schedule.kind) {
        case 'once': {
            const w = toWallClock(schedule.at);
            return `once at ${w.year}-${pad(w.month + 1)}-${pad(w.day)} ${timeOfDay(w.hours * 3600 + w.minutes * 60 + w.seconds, true)}`;
        }
        case 'interval':
            return every(schedule.everyMs);
        case 'window': {
            const withSeconds = schedule.startSec % 60 !== 0 || schedule.endSec % 60 !== 0;
            const window = `between ${timeOfDay(schedule.startSec, withSeconds)} and ${timeOfDay(schedule.endSec, withSeconds)}`;
            const days = daysOfWeek(schedule.daysOfWeek);
            return days === '' ? `once a day ${window}` : `once ${window} ${days}`;
        }
        case 'cron':
            return describeCron(schedule);
        default:
            return assertNever(schedule, 'Unknown schedule kind');
    }
}
