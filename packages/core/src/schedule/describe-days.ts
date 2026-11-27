import { CRON_RANGES, type CronSchedule } from './cron-fields.ts';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
];
const NTH_WORDS = ['first', 'second', 'third', 'fourth', 'fifth'];

/** "a", "a and b", "a, b and c" (or "or"). */
export function joinWords(items: readonly string[], word = 'and'): string {
    return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} ${word} ${items.at(-1)}`;
}

/** Sorted values as words, with runs of three or more written as "a to b". */
export function listOf(values: readonly number[], name: (value: number) => string = String, word = 'and'): string {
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

export const isAll = (values: readonly number[], range: { min: number; max: number }) =>
    values.length === range.max - range.min + 1;

const dayName = (day: number) => DAY_NAMES[day] ?? '';

/** 1st, 2nd, 3rd, 4th, 11th, 21st... */
function ordinal(n: number): string {
    const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
    return `${n}${suffix}`;
}

/** "if it is a Monday or Friday": the weekday condition when day-of-month is restricted too. */
function weekdayCondition(days: readonly number[]): string {
    const noun =
        days.join() === '1,2,3,4,5' ? 'a weekday'
        : days.join() === '0,6' ? 'a weekend day'
        : `a ${listOf(days, dayName, 'or')}`;
    return `if it is ${noun}`;
}

export function describeDaysOfWeek(days: readonly number[]): string {
    if (days.length === 7) return '';
    if (days.join() === '1,2,3,4,5') return 'on weekdays';
    if (days.join() === '0,6') return 'on weekends';
    return `on ${listOf(days, dayName)}`;
}

/**
 * The `nth` words ("first", "second and fourth", "last") when the day-of-month list is exactly made of
 * the 7-day blocks `nth` expands to (1-7, 8-14 ... 29-31, and the last 7 days), else undefined.
 */
function nthWords(daysOfMonth: readonly number[]): string | undefined {
    const remaining = new Set(daysOfMonth);
    const words: string[] = [];
    const take = (block: readonly number[], word: string) => {
        if (block.every(day => remaining.has(day))) {
            block.forEach(day => remaining.delete(day));
            words.push(word);
        }
    };
    NTH_WORDS.forEach((word, index) =>
        take(Array.from({ length: Math.min(7, 31 - 7 * index) }, (_, i) => 7 * index + 1 + i), word)
    );
    take([-7, -6, -5, -4, -3, -2, -1], 'last');
    return remaining.size === 0 && words.length > 0 ? joinWords(words) : undefined;
}

/** Days counted from the end of the month: "the last day", "the last 3 days", "the 2nd-to-last day". */
function fromEndWords(days: readonly number[]): string[] {
    const back = days.map(day => -day); // 1 = the last day; furthest from the end first
    if (back.length >= 2 && back.every((k, i) => k === back.length - i)) return [`the last ${back.length} days`];
    return back.map(k => (k === 1 ? 'the last day' : `the ${ordinal(k)}-to-last day`));
}

function describeDaysOfMonth(daysOfMonth: readonly number[]): string {
    if (isAll(daysOfMonth, CRON_RANGES.daysOfMonth)) return '';
    const counted = daysOfMonth.filter(day => day > 0);
    const fromEnd = fromEndWords(daysOfMonth.filter(day => day < 0));
    if (counted.length === 0) return `on ${joinWords(fromEnd)} of the month`;
    const listed = `day ${listOf(counted)}`;
    if (fromEnd.length === 0) return `on ${listed} of the month`;
    // "day 1 and 15, and the last day": the comma keeps the two lists apart.
    return `on ${listed}${counted.length > 1 ? ',' : ''} and ${joinWords(fromEnd)} of the month`;
}

/** The day and month part of a cron description, e.g. "on the last Friday of the month in March". */
export function describeCronDays(s: CronSchedule, listedTimes: boolean): string {
    const weekdays = describeDaysOfWeek(s.daysOfWeek);
    const months = isAll(s.months, CRON_RANGES.months) ? '' : `in ${listOf(s.months, month => MONTH_NAMES[month - 1] ?? '')}`;
    const monthDays = describeDaysOfMonth(s.daysOfMonth);
    const nth = s.daysOfWeek.length === 1 && monthDays !== '' ? nthWords(s.daysOfMonth) : undefined;
    const days =
        nth !== undefined ? `on the ${nth} ${dayName(s.daysOfWeek[0] ?? 0)} of the month`
        : weekdays !== '' && monthDays !== '' ? `${monthDays}, ${weekdayCondition(s.daysOfWeek)}`
        : weekdays || monthDays || (listedTimes && months === '' ? 'every day' : '');
    return [days, months].filter(Boolean).join(' ');
}
