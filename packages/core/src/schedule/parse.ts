import { ErrorCode, ScheduleError, TaskSchedulerError } from '../errors.ts';
import { SECONDS_PER_DAY } from '../time/calendar.ts';
import { parseDuration } from '../time/duration.ts';
import { parseDays, parseField } from './fields.ts';
import { parseWindow } from './time-of-day.ts';
import type { DayOfWeek, DaysInput, FieldInput, Schedule, ScheduleInput } from './types.ts';

const CRON_FIELDS = ['seconds', 'minutes', 'hours', 'days'] as const; // finest to coarsest
const FIELD_RANGES = {
    seconds: { min: 0, max: 59 },
    minutes: { min: 0, max: 59 },
    hours: { min: 0, max: 23 }
} as const;

function invalid(path: string, message: string): never {
    throw new ScheduleError(ErrorCode.INVALID_SCHEDULE, message, path);
}

function onlyKeys(input: object, allowed: readonly string[], path: string, kind: string): void {
    const extra = Object.keys(input).filter(key => !allowed.includes(key));
    if (extra.length > 0) {
        invalid(path, `a ${kind} schedule takes only ${allowed.map(k => `"${k}"`).join(', ')}; remove ${extra.map(k => `"${k}"`).join(', ')}`);
    }
}

function parseAt(value: unknown, path: string): number {
    const ms =
        value instanceof Date ? value.getTime()
        : typeof value === 'string' ? Date.parse(value)
        : typeof value === 'number' ? value
        : NaN;
    if (!Number.isFinite(ms)) {
        invalid(`${path}.at`, `expected a valid Date, ISO date string or epoch milliseconds, got ${JSON.stringify(value)}`);
    }
    return ms;
}

function freezeSchedule<T extends Schedule>(schedule: T): T {
    return Object.freeze(schedule);
}

function parseCron(input: Record<string, unknown>, path: string): Schedule {
    // Fields finer than the finest one given default to 0; coarser ones default to every value.
    const finest = CRON_FIELDS.findIndex(field => input[field] !== undefined);
    if (finest === -1) {
        invalid(path, 'is empty; give "at", "every", "between", or at least one of "days", "hours", "minutes", "seconds"');
    }
    const field = (name: 'seconds' | 'minutes' | 'hours') => {
        const value = input[name] as FieldInput | undefined;
        const range = { ...FIELD_RANGES[name], path: `${path}.${name}` };
        if (value !== undefined) {
            return parseField(value, range);
        }
        return CRON_FIELDS.indexOf(name) < finest ? Object.freeze([0]) : parseField('*', range);
    };
    return freezeSchedule({
        kind: 'cron',
        seconds: field('seconds'),
        minutes: field('minutes'),
        hours: field('hours'),
        daysOfWeek: parseDays(input.days as DaysInput | undefined, `${path}.days`)
    });
}

/** Re-validates an already canonical schedule (e.g. one loaded from storage). */
function parseCanonical(input: Schedule, path: string): Schedule {
    switch (input.kind) {
        case 'once':
            onlyKeys(input, ['kind', 'at'], path, 'once');
            return freezeSchedule({ kind: 'once', at: parseAt(input.at, path) });
        case 'interval': {
            onlyKeys(input, ['kind', 'everyMs'], path, 'interval');
            return freezeSchedule({ kind: 'interval', everyMs: positiveDuration(input.everyMs, `${path}.everyMs`) });
        }
        case 'cron':
            onlyKeys(input, ['kind', 'seconds', 'minutes', 'hours', 'daysOfWeek'], path, 'cron');
            return freezeSchedule({
                kind: 'cron',
                seconds: parseField(input.seconds, { ...FIELD_RANGES.seconds, path: `${path}.seconds` }),
                minutes: parseField(input.minutes, { ...FIELD_RANGES.minutes, path: `${path}.minutes` }),
                hours: parseField(input.hours, { ...FIELD_RANGES.hours, path: `${path}.hours` }),
                daysOfWeek: parseDays(input.daysOfWeek as readonly DayOfWeek[], `${path}.daysOfWeek`)
            });
        case 'window': {
            onlyKeys(input, ['kind', 'startSec', 'endSec', 'daysOfWeek'], path, 'window');
            const inDay = (value: number, name: string) => {
                if (!Number.isInteger(value) || value < 0 || value >= SECONDS_PER_DAY) {
                    invalid(`${path}.${name}`, `must be a whole number of seconds from 0 to ${SECONDS_PER_DAY - 1}`);
                }
                return value;
            };
            const startSec = inDay(input.startSec, 'startSec');
            const endSec = inDay(input.endSec, 'endSec');
            if (endSec < startSec) {
                invalid(path, 'endSec must not be before startSec');
            }
            return freezeSchedule({
                kind: 'window',
                startSec,
                endSec,
                daysOfWeek: parseDays(input.daysOfWeek as readonly DayOfWeek[], `${path}.daysOfWeek`)
            });
        }
        default:
            return invalid(`${path}.kind`, `unknown schedule kind ${JSON.stringify((input as { kind: unknown }).kind)}`);
    }
}

function positiveDuration(value: unknown, path: string): number {
    let ms: number;
    try {
        ms = parseDuration(value as never, path);
    } catch (error) {
        if (error instanceof TaskSchedulerError) {
            throw new ScheduleError(ErrorCode.INVALID_SCHEDULE, error.message.replace(`${path}: `, ''), path);
        }
        throw error;
    }
    if (ms < 1) {
        invalid(path, 'must be at least 1 millisecond');
    }
    return ms;
}

/**
 * Turns any accepted schedule input into a frozen, validated `Schedule`.
 * This is the only place user-provided schedule values are interpreted; it throws
 * `ScheduleError` for anything it can't read instead of letting bad values reach the scheduler.
 */
export function parseSchedule(input: ScheduleInput, path = 'schedule'): Schedule {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
        return invalid(path, `expected an object such as { every: '5m' }, got ${JSON.stringify(input)}`);
    }
    if ('kind' in input) {
        return parseCanonical(input, path);
    }

    const raw = input as Record<string, unknown>;
    if ('at' in raw) {
        onlyKeys(raw, ['at'], path, 'one-off');
        return freezeSchedule({ kind: 'once', at: parseAt(raw.at, path) });
    }
    if ('every' in raw) {
        onlyKeys(raw, ['every'], path, 'interval');
        return freezeSchedule({ kind: 'interval', everyMs: positiveDuration(raw.every, `${path}.every`) });
    }
    if ('between' in raw) {
        onlyKeys(raw, ['between', 'days'], path, 'time-window');
        const { startSec, endSec } = parseWindow(raw.between as string, `${path}.between`);
        return freezeSchedule({
            kind: 'window',
            startSec,
            endSec,
            daysOfWeek: parseDays(raw.days as DaysInput | undefined, `${path}.days`)
        });
    }
    onlyKeys(raw, ['days', 'hours', 'minutes', 'seconds'], path, 'cron-like');
    return parseCron(raw, path);
}
