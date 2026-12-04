import { ErrorCode, ScheduleError } from '../errors.ts';
import type { DayOfWeek, DaysInput, FieldInput } from './types.ts';

export const ALL_DAYS: readonly DayOfWeek[] = Object.freeze([0, 1, 2, 3, 4, 5, 6]);

const DAY_NAMES: Readonly<Record<string, DayOfWeek>> = (() => {
    const full = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const names: Record<string, DayOfWeek> = {};
    full.forEach((name, index) => {
        const day = index as DayOfWeek;
        names[name] = day;
        names[name.slice(0, 3)] = day; // sun, mon, ...
        names[name.slice(0, 2)] = day; // su, mo, ...
    });
    return names;
})();

const DAY_KEYWORDS: Readonly<Record<string, readonly DayOfWeek[]>> = {
    '*': ALL_DAYS,
    everyday: ALL_DAYS,
    daily: ALL_DAYS,
    weekdays: [1, 2, 3, 4, 5],
    weekends: [0, 6]
};

const INTEGER = /^\d+$/;

function invalid(path: string, message: string): never {
    throw new ScheduleError(ErrorCode.INVALID_SCHEDULE, message, path);
}

export function sortedUnique<T extends number>(values: Iterable<T>): readonly T[] {
    return Object.freeze([...new Set(values)].sort((a, b) => a - b));
}

interface FieldRange {
    min: number;
    max: number;
    path: string;
}

// An empty string usually comes from an unset environment variable; the old scheduler read it as '*'.
const EMPTY_FIELD = 'is an empty string; leave the field out for its default, or use "*" for every value';

/**
 * Parses one cron-like field into a sorted, de-duplicated list within [min, max].
 * Accepts a number, an array of numbers, or a string of comma-separated parts,
 * each `*`, `n`, `a-b`, `*\/step`, `a-b/step` or `a/step` (from a to max).
 */
export function parseField(input: FieldInput, { min, max, path }: FieldRange): readonly number[] {
    const checkValue = (value: number): number => {
        if (!Number.isInteger(value) || value < min || value > max) {
            invalid(path, `${JSON.stringify(value)} is not a whole number from ${min} to ${max}`);
        }
        return value;
    };

    if (typeof input === 'number') {
        return Object.freeze([checkValue(input)]);
    }
    if (Array.isArray(input)) {
        if (input.length === 0) {
            invalid(path, 'must not be an empty list');
        }
        return sortedUnique(input.map(checkValue));
    }
    if (typeof input !== 'string') {
        return invalid(path, `expected a number, a list of numbers or a string, got ${JSON.stringify(input)}`);
    }
    if (input.trim() === '') {
        invalid(path, EMPTY_FIELD);
    }

    const values: number[] = [];
    for (const rawPart of input.split(',')) {
        const part = rawPart.trim();
        const [rangeText = '', stepText, extra] = part.split('/');
        if (extra !== undefined || rangeText === '') {
            invalid(path, `can't read ${JSON.stringify(part)}`);
        }

        let from: number;
        let to: number;
        if (rangeText === '*') {
            from = min;
            to = max;
        } else {
            const [startText = '', endText, extraEnd] = rangeText.split('-');
            if (extraEnd !== undefined || !INTEGER.test(startText) || (endText !== undefined && !INTEGER.test(endText))) {
                invalid(path, `can't read ${JSON.stringify(part)}`);
            }
            from = checkValue(Number(startText));
            // `a/step` means "from a to the end of the range"
            to = endText !== undefined ? checkValue(Number(endText)) : stepText !== undefined ? max : from;
            if (from > to) {
                invalid(path, `range ${JSON.stringify(rangeText)} runs backwards`);
            }
        }

        let step = 1;
        if (stepText !== undefined) {
            if (!INTEGER.test(stepText) || Number(stepText) < 1) {
                invalid(path, `step in ${JSON.stringify(part)} must be a whole number of at least 1`);
            }
            step = Number(stepText);
        }

        for (let value = from; value <= to; value += step) {
            values.push(value);
        }
    }
    return sortedUnique(values);
}

function parseDayToken(token: string, path: string): DayOfWeek {
    const text = token.trim().toLowerCase();
    const named = DAY_NAMES[text];
    if (named !== undefined) {
        return named;
    }
    if (INTEGER.test(text) && Number(text) <= 7) {
        return (Number(text) % 7) as DayOfWeek;
    }
    return invalid(
        path,
        `unknown day ${JSON.stringify(token)}; use names like "Monday", "Mon" or "Mo", or numbers 0-7 (0 and 7 are Sunday)`
    );
}

/** Days from `from` to `to`, inclusive. Ranges may wrap around the week: 'Fri-Mon' is Fri, Sat, Sun, Mon. */
function dayRange(from: DayOfWeek, to: DayOfWeek): DayOfWeek[] {
    const length = ((to - from + 7) % 7) + 1;
    return Array.from({ length }, (_, offset) => ((from + offset) % 7) as DayOfWeek);
}

/** Parses days of the week into sorted, unique day numbers (0 = Sunday). `undefined` means every day. */
export function parseDays(input: DaysInput | undefined, path: string): readonly DayOfWeek[] {
    if (input === undefined) {
        return ALL_DAYS;
    }

    const days: DayOfWeek[] = [];
    if (typeof input === 'string') {
        if (input.trim() === '') {
            invalid(path, EMPTY_FIELD);
        }
        const keyword = DAY_KEYWORDS[input.trim().toLowerCase()];
        if (keyword !== undefined) {
            return sortedUnique(keyword);
        }
        for (const part of input.split(',')) {
            const [start = '', end, extra] = part.split('-');
            if (extra !== undefined) {
                invalid(path, `can't read ${JSON.stringify(part.trim())}`);
            }
            const from = parseDayToken(start, path);
            days.push(...(end === undefined ? [from] : dayRange(from, parseDayToken(end, path))));
        }
    } else if (Array.isArray(input)) {
        for (const item of input) {
            if (typeof item === 'number') {
                if (!Number.isInteger(item) || item < 0 || item > 7) {
                    invalid(path, `${item} is not a day number from 0 to 7`);
                }
                days.push((item % 7) as DayOfWeek);
            } else if (typeof item === 'string') {
                days.push(parseDayToken(item, path));
            } else {
                invalid(path, `expected day names or numbers, got ${JSON.stringify(item)}`);
            }
        }
    } else {
        return invalid(path, `expected a string or a list of days, got ${JSON.stringify(input)}`);
    }

    if (days.length === 0) {
        invalid(path, 'must name at least one day');
    }
    return sortedUnique(days);
}
