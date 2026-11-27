import { ErrorCode, ScheduleError } from '../errors.ts';
import { daysInMonth } from '../time/calendar.ts';
import { parseDays, parseField } from './fields.ts';
import { parseMonths } from './months.ts';
import type { DayOfWeek, DaysInput, FieldInput, MonthsInput, Schedule } from './types.ts';

export type CronSchedule = Extract<Schedule, { kind: 'cron' }>;

export interface CronFieldsInput {
    readonly months?: MonthsInput;
    readonly daysOfMonth?: FieldInput;
    readonly days?: DaysInput;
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
const LEVEL = { seconds: 0, minutes: 1, hours: 2, days: 3, daysOfMonth: 3, months: 4 } as const;
const FIELD_NAMES = Object.keys(LEVEL) as (keyof typeof LEVEL)[];

/** A leap year, so February 29 counts as a day that exists. */
const LEAP_YEAR = 2024;

function invalid(path: string, message: string): never {
    throw new ScheduleError(ErrorCode.INVALID_SCHEDULE, message, path);
}

/**
 * Freezes a cron schedule after checking that it can ever match, so a date like February 31
 * fails when the task is added instead of disabling the task when it is first planned.
 */
export function toCronSchedule(fields: Omit<CronSchedule, 'kind'>, path: string): CronSchedule {
    const existing = fields.months.flatMap(month =>
        fields.daysOfMonth
            .filter(day => day <= daysInMonth({ year: LEAP_YEAR, month: month - 1 }))
            .map(day => ({ month, day }))
    );
    if (existing.length === 0) {
        invalid(
            `${path}.daysOfMonth`,
            `day ${fields.daysOfMonth.join(',')} never occurs in month ${fields.months.join(',')}`
        );
    }
    if (fields.daysOfWeek.length < 7 && existing.every(({ month, day }) => month === 2 && day === 29)) {
        invalid(path, 'February 29 falls on a given weekday only once every 28 years; drop "days" or pick another date');
    }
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
            return parseField(value, range);
        }
        return minimumByDefault ? Object.freeze([range.min]) : parseField('*', range);
    };

    return toCronSchedule(
        {
            seconds: field('seconds', LEVEL.seconds < finest),
            minutes: field('minutes', LEVEL.minutes < finest),
            hours: field('hours', LEVEL.hours < finest),
            // Only months given: the 1st of the month. With `days` given, any day of the month.
            daysOfMonth: field('daysOfMonth', finest === LEVEL.months),
            months: input.months === undefined ? parseField('*', { ...CRON_RANGES.months, path }) : parseMonths(input.months, `${path}.months`),
            daysOfWeek: parseDays(input.days, `${path}.days`)
        },
        path
    );
}

/** Re-validates the canonical cron form (e.g. a schedule loaded from storage). */
export function parseCanonicalCron(input: CronSchedule, path: string): CronSchedule {
    const field = (name: keyof typeof CRON_RANGES) =>
        parseField(input[name], { ...CRON_RANGES[name], path: `${path}.${name}` });
    return toCronSchedule(
        {
            seconds: field('seconds'),
            minutes: field('minutes'),
            hours: field('hours'),
            daysOfMonth: field('daysOfMonth'),
            months: field('months'),
            daysOfWeek: parseDays(input.daysOfWeek as readonly DayOfWeek[], `${path}.daysOfWeek`)
        },
        path
    );
}
