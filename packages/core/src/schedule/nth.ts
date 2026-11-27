import { ErrorCode, ScheduleError } from '../errors.ts';
import { sortedUnique } from './fields.ts';
import type { DayOfWeek, NthInput } from './types.ts';

function invalid(path: string, message: string): never {
    throw new ScheduleError(ErrorCode.INVALID_SCHEDULE, message, path);
}

/** The days of the month the nth occurrence of a weekday can fall on: 1 is days 1-7, 5 is 29-31, last is the last 7. */
function blockOf(nth: number | 'last'): number[] {
    if (nth === 'last') return [-7, -6, -5, -4, -3, -2, -1];
    const first = 7 * (nth - 1) + 1;
    return Array.from({ length: Math.min(7, 32 - first) }, (_, i) => first + i);
}

/**
 * Turns `nth` (1-5, `'last'`, or a list of those) into the days of the month it stands for, so the
 * canonical form needs no extra field: `{ days: 'Fri', nth: 'last' }` is Friday on one of the last 7 days.
 *
 * `nth` needs `days` to be exactly one weekday, and can't be combined with `daysOfMonth`.
 */
export function parseNth(
    nth: NthInput,
    days: readonly DayOfWeek[] | undefined,
    hasDaysOfMonth: boolean,
    path: string
): readonly number[] {
    if (days?.length !== 1) {
        invalid(
            `${path}.nth`,
            '"nth" picks the nth occurrence of one weekday in the month (like the last Friday), so "days" must be a single weekday; use one task per weekday'
        );
    }
    if (hasDaysOfMonth) {
        invalid(path, 'use "nth" or "daysOfMonth", not both');
    }
    const items: readonly unknown[] = Array.isArray(nth) ? nth : [nth];
    if (items.length === 0) {
        invalid(`${path}.nth`, 'must not be an empty list');
    }
    const values = items.flatMap(item => {
        if (item !== 'last' && !(typeof item === 'number' && Number.isInteger(item) && item >= 1 && item <= 5)) {
            invalid(`${path}.nth`, `${JSON.stringify(item)} is not 1 to 5 or "last"`);
        }
        return blockOf(item as number | 'last');
    });
    return sortedUnique(values);
}
