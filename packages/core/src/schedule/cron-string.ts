import { ErrorCode, ScheduleError } from '../errors.ts';
import type { CronFieldsInput } from './cron-fields.ts';
import { parseField } from './fields.ts';

const MACROS: Readonly<Record<string, string>> = {
    '@yearly': '0 0 0 1 1 *',
    '@annually': '0 0 0 1 1 *',
    '@monthly': '0 0 0 1 * *',
    '@weekly': '0 0 0 * * 0',
    '@daily': '0 0 0 * * *',
    '@hourly': '0 0 * * * *'
};

function invalid(path: string, message: string): never {
    throw new ScheduleError(ErrorCode.INVALID_SCHEDULE, message, path);
}

/** Day-of-week with a step (`*\/2`, `1-5/2`) is numeric; everything else (names, ranges, lists) goes to `parseDays`. */
function dayOfWeekField(text: string, path: string): string | readonly number[] {
    if (!text.includes('/')) {
        return text;
    }
    return parseField(text, { min: 0, max: 7, path }).map(day => day % 7);
}

/**
 * Splits a cron expression into the object form's fields.
 *
 * - 5 fields: minute hour day-of-month month day-of-week (seconds are 0); 6 fields: seconds first.
 * - `?` means the same as `*`. Month and day names work. 7 is Sunday, like 0.
 * - Restricting both day-of-month and day-of-week is rejected: classic cron runs when *either*
 *   matches, this scheduler when *both* do, so the object form must say which is meant.
 */
export function cronToFields(text: unknown, path: string): CronFieldsInput {
    if (typeof text !== 'string') {
        return invalid(path, `expected a cron expression like "0 9 * * Mon-Fri", got ${JSON.stringify(text)}`);
    }
    const trimmed = text.trim();
    const expanded = MACROS[trimmed.toLowerCase()];
    if (expanded === undefined && trimmed.startsWith('@')) {
        invalid(path, `unknown macro ${JSON.stringify(trimmed)}; use one of ${Object.keys(MACROS).join(', ')}`);
    }

    const parts = (expanded ?? trimmed).split(/\s+/).map(part => (part === '?' ? '*' : part));
    if (parts.length !== 5 && parts.length !== 6) {
        invalid(
            path,
            `${JSON.stringify(text)} has ${parts.length} fields; expected 5 (minute hour day-of-month month day-of-week) or 6 (seconds first)`
        );
    }
    const [seconds = '', minutes = '', hours = '', daysOfMonth = '', months = '', days = ''] =
        parts.length === 6 ? parts : ['0', ...parts];

    if (daysOfMonth !== '*' && days !== '*') {
        invalid(
            path,
            `${JSON.stringify(text)} restricts both day-of-month (${daysOfMonth}) and day-of-week (${days}). ` +
                'Classic cron runs when either matches; this scheduler would need both. ' +
                'Write it as { daysOfMonth, days, ... } (both must match) or as two tasks (either one)'
        );
    }
    return { seconds, minutes, hours, daysOfMonth, months, days: dayOfWeekField(days, `${path}.days`) };
}
