import { ErrorCode, ScheduleError, TaskSchedulerError } from '../errors.ts';
import { SECONDS_PER_DAY } from '../time/calendar.ts';
import { parseDuration } from '../time/duration.ts';
import { parseBounds } from './bounds.ts';
import { parseCanonicalCron, parseCronFields, type CronFieldsInput } from './cron-fields.ts';
import { cronToFields } from './cron-string.ts';
import { parseDays } from './fields.ts';
import { parseWindow } from './time-of-day.ts';
import type { DayOfWeek, DaysInput, Schedule, ScheduleInput } from './types.ts';

function invalid(path: string, message: string): never {
    throw new ScheduleError(ErrorCode.INVALID_SCHEDULE, message, path);
}

function onlyKeys(input: object, allowed: readonly string[], path: string, kind: string): void {
    const extra = Object.keys(input).filter(key => !allowed.includes(key));
    if (extra.length > 0) {
        invalid(path, `${/^[aeiu]/.test(kind) ? 'an' : 'a'} ${kind} schedule takes only ${allowed.map(k => `"${k}"`).join(', ')}; remove ${extra.map(k => `"${k}"`).join(', ')}`);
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

const BOUND_KEYS = ['from', 'until', 'times'] as const;

function freezeSchedule<T extends Schedule>(schedule: T): T {
    return Object.freeze(schedule);
}

/** Adds the parsed bounds to an already frozen schedule (leaving it as is when there are none). */
function withBounds(schedule: Exclude<Schedule, { kind: 'once' }>, raw: object, path: string): Schedule {
    const bounds = parseBounds(raw, schedule.kind, path);
    return Object.keys(bounds).length === 0 ? schedule : freezeSchedule({ ...schedule, ...bounds });
}

/** Re-validates an already canonical schedule (e.g. one loaded from storage). */
function parseCanonical(input: Schedule, path: string): Schedule {
    switch (input.kind) {
        case 'once':
            onlyKeys(input, ['kind', 'at'], path, 'once');
            return freezeSchedule({ kind: 'once', at: parseAt(input.at, path) });
        case 'interval': {
            onlyKeys(input, ['kind', 'everyMs', ...BOUND_KEYS], path, 'interval');
            return withBounds({ kind: 'interval', everyMs: positiveDuration(input.everyMs, `${path}.everyMs`) }, input, path);
        }
        case 'cron':
            onlyKeys(input, ['kind', 'seconds', 'minutes', 'hours', 'daysOfMonth', 'months', 'daysOfWeek', ...BOUND_KEYS], path, 'cron');
            return withBounds(parseCanonicalCron(input, path), input, path);
        case 'window': {
            onlyKeys(input, ['kind', 'startSec', 'endSec', 'daysOfWeek', ...BOUND_KEYS], path, 'window');
            const inDay = (value: number, name: string) => {
                if (!Number.isInteger(value) || value < 0 || value >= SECONDS_PER_DAY) {
                    invalid(`${path}.${name}`, `must be a whole number of seconds from 0 to ${SECONDS_PER_DAY - 1}`);
                }
                return value;
            };
            const window = {
                kind: 'window',
                startSec: inDay(input.startSec, 'startSec'),
                endSec: inDay(input.endSec, 'endSec'),
                daysOfWeek: parseDays(input.daysOfWeek as readonly DayOfWeek[], `${path}.daysOfWeek`)
            } as const;
            return withBounds(window, input, path);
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
        onlyKeys(raw, ['every', ...BOUND_KEYS], path, 'interval');
        return withBounds({ kind: 'interval', everyMs: positiveDuration(raw.every, `${path}.every`) }, raw, path);
    }
    if ('between' in raw) {
        if ('nth' in raw) {
            invalid(`${path}.nth`, `a time window has no day of the month, so "nth" can't apply; use a cron-like schedule`);
        }
        onlyKeys(raw, ['between', 'days', ...BOUND_KEYS], path, 'time-window');
        const { startSec, endSec } = parseWindow(raw.between as string, `${path}.between`);
        const daysOfWeek = parseDays(raw.days as DaysInput | undefined, `${path}.days`);
        return withBounds({ kind: 'window', startSec, endSec, daysOfWeek }, raw, path);
    }
    if ('cron' in raw) {
        onlyKeys(raw, ['cron', ...BOUND_KEYS], path, 'cron');
        return withBounds(parseCronFields(cronToFields(raw.cron, `${path}.cron`), `${path}.cron`), raw, path);
    }
    onlyKeys(raw, ['months', 'daysOfMonth', 'days', 'nth', 'hours', 'minutes', 'seconds', ...BOUND_KEYS], path, 'cron-like');
    return withBounds(parseCronFields(raw as CronFieldsInput, path), raw, path);
}
