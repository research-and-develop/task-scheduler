import { ErrorCode, ScheduleError } from '../errors.ts';
import { parseField } from './fields.ts';
import type { MonthsInput } from './types.ts';

const MONTH_NAMES: Readonly<Record<string, number>> = (() => {
    const full = [
        'january', 'february', 'march', 'april', 'may', 'june',
        'july', 'august', 'september', 'october', 'november', 'december'
    ];
    const names: Record<string, number> = {};
    full.forEach((name, index) => {
        names[name] = index + 1;
        names[name.slice(0, 3)] = index + 1;
    });
    return names;
})();

const WORD = /[a-z]+/gi;

/** Replaces month names in a field string with their numbers: `'Jan-Mar'` becomes `'1-3'`. */
function namesToNumbers(text: string, path: string): string {
    return text.replace(WORD, word => {
        const month = MONTH_NAMES[word.toLowerCase()];
        if (month === undefined) {
            throw new ScheduleError(
                ErrorCode.INVALID_SCHEDULE,
                `unknown month ${JSON.stringify(word)}; use names like "January" or "Jan", or numbers 1-12`,
                path
            );
        }
        return String(month);
    });
}

/** Parses months into sorted, unique numbers 1-12. Accepts everything `parseField` does, plus month names. */
export function parseMonths(input: MonthsInput, path: string): readonly number[] {
    const range = { min: 1, max: 12, path };
    if (typeof input === 'string') {
        return parseField(namesToNumbers(input, path), range);
    }
    if (Array.isArray(input)) {
        const numbers = input.map(item => (typeof item === 'string' ? Number(namesToNumbers(item, path)) : item));
        return parseField(numbers, range);
    }
    return parseField(input as number, range);
}
