import { ErrorCode, ScheduleError } from '../errors.ts';
import { parseDaysOfMonth } from './days-of-month.ts';
import { parseDays, parseField } from './fields.ts';
import { parseMonths } from './months.ts';
import { parseNth } from './nth.ts';
import { checkReachable } from './reachability.ts';
import type { DayOfWeek, DaysInput, FieldInput, MonthsInput, NthInput, Schedule } from './types.ts';

export type CronSchedule = Extract<Schedule, { kind: 'cron' }>;

export interface CronFieldsInput {
    readonly months?: MonthsInput;
    readonly daysOfMonth?: FieldInput;
    readonly days?: DaysInput;
    readonly nth?: NthInput;
    readonly hours?: FieldInput;
    readonly minutes?: FieldInput;
    readonly seconds?: FieldInput;
}

export const CRON_RANGES = {
    seconds: { min: 0, max: 59 },
    minutes: { min: 0, max: 59 },
    hours: { min: 0, max: 23 },
    daysOfMonth: { min: 1, max: 31 },
    months: { min: 1, max: 12 }
} as const;

/** How fine each field is. Fields finer than the finest one given default to their minimum. */
const LEVEL = { seconds: 0, minutes: 1, hours: 2, days: 3, daysOfMonth: 3, nth: 3, months: 4 } as const;
const FIELD_NAMES = Object.keys(LEVEL) as (keyof typeof LEVEL)[];

function invalid(path: string, message: string): never {
    throw new ScheduleError(ErrorCode.INVALID_SCHEDULE, message, path);
}

/**
 * Freezes a cron schedule after checking that it can ever match, so a date like February 31
 * fails when the task is added instead of disabling the task when it is first planned.
 */
export function toCronSchedule(fields: Omit<CronSchedule, 'kind'>, path: string): CronSchedule {
    checkReachable(fields, path);
    return Object.freeze({ kind: 'cron', ...fields });
}

/**
 * The cron-like object form: `{ months, daysOfMonth, days, hours, minutes, seconds }`.
 * Fields finer than the finest one given default to their minimum (0, or the 1st of the month),
 * coarser ones to every value.
 */
export function parseCronFields(input: CronFieldsInput, path: string): CronSchedule {
    const given = FIELD_NAMES.filter(name => input[name] !== undefined);
    if (given.length === 0) {
        invalid(
            path,
            'is empty; give "at", "every", "between", "cron", or at least one of "months", "daysOfMonth", "days", "hours", "minutes", "seconds"'
        );
    }
    const finest = Math.min(...given.map(name => LEVEL[name]));

    const field = (name: 'seconds' | 'minutes' | 'hours' | 'daysOfMonth', minimumByDefault: boolean) => {
        const range = { ...CRON_RANGES[name], path: `${path}.${name}` };
        const value = input[name];
        if (value !== undefined) {
            return name === 'daysOfMonth' ? parseDaysOfMonth(value, range.path) : parseField(value, range);
        }
        return minimumByDefault ? Object.freeze([range.min]) : parseField('*', range);
    };
    const daysOfWeek = parseDays(input.days, `${path}.days`);
    const daysOfMonth = () =>
        input.nth === undefined
            ? field('daysOfMonth', finest === LEVEL.months)
            : parseNth(input.nth, input.days === undefined ? undefined : daysOfWeek, input.daysOfMonth !== undefined, path);

    return toCronSchedule(
        {
            seconds: field('seconds', LEVEL.seconds < finest),
            minutes: field('minutes', LEVEL.minutes < finest),
            hours: field('hours', LEVEL.hours < finest),
            // Only months given: the 1st of the month. With `days` given, any day of the month.
            daysOfMonth: daysOfMonth(),
            months: input.months === undefined ? parseField('*', { ...CRON_RANGES.months, path }) : parseMonths(input.months, `${path}.months`),
            daysOfWeek
        },
        path
    );
}

/** Re-validates the canonical cron form (e.g. a schedule loaded from storage). */
export function parseCanonicalCron(input: CronSchedule, path: string): CronSchedule {
    const field = (name: Exclude<keyof typeof CRON_RANGES, 'daysOfMonth'>) =>
        parseField(input[name], { ...CRON_RANGES[name], path: `${path}.${name}` });
    return toCronSchedule(
        {
            seconds: field('seconds'),
            minutes: field('minutes'),
            hours: field('hours'),
            daysOfMonth: parseDaysOfMonth(input.daysOfMonth, `${path}.daysOfMonth`),
            months: field('months'),
            daysOfWeek: parseDays(input.daysOfWeek as readonly DayOfWeek[], `${path}.daysOfWeek`)
        },
        path
    );
}
