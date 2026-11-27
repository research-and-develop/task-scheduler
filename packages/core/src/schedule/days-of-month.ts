import { ErrorCode, ScheduleError } from '../errors.ts';
import { daysInMonth, type CalendarDate } from '../time/calendar.ts';
import { parseField, sortedUnique } from './fields.ts';
import type { FieldInput } from './types.ts';

/** `L` is the last day of the month, `L-n` the day n days before it. */
const FROM_END = /^L(?:-(\d+))?$/i;

function invalid(path: string, message: string): never {
    throw new ScheduleError(ErrorCode.INVALID_SCHEDULE, message, path);
}

/** A day counted from the end of the month: -1 is the last day, -31 the 31st-to-last. */
function checkFromEnd(value: number, path: string): number {
    if (!Number.isInteger(value) || value < -31 || value > -1) {
        invalid(path, `${JSON.stringify(value)} is not a whole number from 1 to 31, or from -31 to -1 (-1 is the last day)`);
    }
    return value;
}

/** One `L` form, as a negative day. Anything else containing `L` or `W` gets an error saying what to write instead. */
function fromEndPart(part: string, path: string): number {
    if (/w/i.test(part)) {
        invalid(path, `"W" (nearest weekday) in ${JSON.stringify(part)} isn't supported; list the days, or use "days" with "nth"`);
    }
    if (part.includes('/')) {
        invalid(path, `${JSON.stringify(part)}: days counted from the end of the month can't take a step; list them ("L-4,L-2,L") or use "nth"`);
    }
    const match = FROM_END.exec(part);
    if (match === null) {
        return invalid(path, `${JSON.stringify(part)}: days counted from the end of the month can't form a range; list them ("L-2,L-1,L") or use "nth"`);
    }
    const before = Number(match[1] ?? 0);
    if (match[1] !== undefined && before === 0) {
        invalid(path, `write "L" for the last day, not ${JSON.stringify(part)}`);
    }
    if (before > 30) {
        invalid(path, `${JSON.stringify(part)}: "L-n" takes n from 1 to 30`);
    }
    return -(before + 1);
}

/**
 * Parses days of the month into a sorted, unique list of 1..31 and -31..-1 (negatives first).
 * A negative day counts from the end of the month: -1 is the last day, -2 the day before it.
 *
 * - Numbers: 1 to 31, or -31 to -1, alone or in a list (`[1, -1]` is the first and the last day).
 * - Strings: everything `parseField` reads, plus `L` (the last day) and `L-n` (n days before it) as list items
 *   (`'1,15,L'`). The `L` forms can't be used in ranges or steps.
 */
export function parseDaysOfMonth(input: FieldInput, path: string): readonly number[] {
    const range = { min: 1, max: 31, path };
    const fromEnd: number[] = [];
    let counted: FieldInput = input;

    if (typeof input === 'number' && input < 0) {
        return Object.freeze([checkFromEnd(input, path)]);
    }
    if (Array.isArray(input)) {
        const values = input as readonly number[];
        fromEnd.push(...values.filter(value => typeof value === 'number' && value < 0).map(value => checkFromEnd(value, path)));
        counted = values.filter(value => !(typeof value === 'number' && value < 0));
        if (values.length === 0) {
            invalid(path, 'must not be an empty list');
        }
    } else if (typeof input === 'string') {
        const parts = input.split(',').map(part => part.trim());
        for (const part of parts) {
            if (/^-\d+$/.test(part)) {
                const before = Number(part.slice(1)) - 1;
                invalid(path, `${JSON.stringify(part)} in a string isn't read as a day from the end; write "${before === 0 ? 'L' : `L-${before}`}" (or the number ${part})`);
            }
            if (/[lw]/i.test(part)) {
                fromEnd.push(fromEndPart(part, path));
            }
        }
        const rest = parts.filter(part => !/[lw]/i.test(part));
        counted = rest.join(',');
        if (rest.length === 0) {
            return sortedUnique(fromEnd);
        }
    }

    const counting = Array.isArray(counted) && counted.length === 0 ? [] : parseField(counted, range);
    return sortedUnique([...fromEnd, ...counting]);
}

/** Whether a date's day of the month is in a parsed day-of-month list, counting negatives from the month's end. */
export function dayOfMonthMatches(daysOfMonth: readonly number[], date: CalendarDate): boolean {
    if (daysOfMonth.includes(date.day)) return true;
    // Negatives sort first, so a list without them is done here.
    return (daysOfMonth[0] ?? 0) < 0 && daysOfMonth.includes(date.day - daysInMonth(date) - 1);
}
