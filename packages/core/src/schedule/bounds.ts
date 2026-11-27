import { ErrorCode, ScheduleError } from '../errors.ts';
import { addDays, fromWallClock, type CalendarDate } from '../time/calendar.ts';
import type { Schedule, ScheduleBounds, ScheduleCursor } from './types.ts';

/** The most runs `times` can ask for. */
export const MAX_TIMES = 1_000_000;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

type BoundedSchedule = Exclude<Schedule, { kind: 'once' }>;

function invalid(path: string, message: string): never {
    throw new ScheduleError(ErrorCode.INVALID_SCHEDULE, message, path);
}

/** A `'YYYY-MM-DD'` string as a calendar date, or undefined when the string isn't one. Throws for a date that doesn't exist. */
function dateOnly(text: string, path: string): CalendarDate | undefined {
    const match = DATE_ONLY.exec(text.trim());
    if (match === null) return undefined;
    const date = { year: Number(match[1]), month: Number(match[2]) - 1, day: Number(match[3]) };
    const normalized = addDays(date, 0);
    if (normalized.month !== date.month || normalized.day !== date.day) {
        invalid(path, `${JSON.stringify(text)} is not a date that exists`);
    }
    return date;
}

/**
 * Reads `from` or `until` into epoch ms. A Date or epoch ms is taken as is; an ISO date-time string is
 * parsed as usual (no offset means local time). A date-only string is local midnight for `from`, and the
 * end of that local day for `until`; `Date.parse` would read it as UTC midnight instead.
 */
export function parseBound(value: unknown, end: 'from' | 'until', path: string): number {
    let ms = NaN;
    if (value instanceof Date || typeof value === 'number') {
        ms = Number(value);
    } else if (typeof value === 'string') {
        const date = dateOnly(value, path);
        ms = date === undefined ? Date.parse(value) : end === 'from' ? fromWallClock(date) : fromWallClock(addDays(date, 1)) - 1;
    }
    if (!Number.isFinite(ms)) {
        invalid(path, `expected a valid Date, ISO date string or epoch milliseconds, got ${JSON.stringify(value)}`);
    }
    return ms;
}

/**
 * Reads the bounds of a repeating schedule. Cron and window schedules run on whole seconds, so their
 * `from` is rounded up and `until` down: a `from` of 09:00:00.500 can't let 09:00:00 through.
 * Unset bounds are left out, never written as `undefined`.
 */
export function parseBounds(input: object, kind: BoundedSchedule['kind'], path: string): ScheduleBounds {
    const raw = input as Readonly<Record<string, unknown>>;
    const wholeSeconds = kind !== 'interval';
    const bounds: { from?: number; until?: number; times?: number } = {};
    if (raw.from !== undefined) {
        const ms = parseBound(raw.from, 'from', `${path}.from`);
        bounds.from = wholeSeconds ? Math.ceil(ms / 1000) * 1000 : ms;
    }
    if (raw.until !== undefined) {
        const ms = parseBound(raw.until, 'until', `${path}.until`);
        bounds.until = wholeSeconds ? Math.floor(ms / 1000) * 1000 : ms;
    }
    if (bounds.from !== undefined && bounds.until !== undefined && bounds.until < bounds.from) {
        invalid(`${path}.until`, `is before "from" (${new Date(bounds.from).toISOString()}), so the schedule could never run`);
    }
    if (raw.times !== undefined) {
        const times = raw.times;
        if (typeof times !== 'number' || !Number.isInteger(times) || times < 1 || times > MAX_TIMES) {
            invalid(`${path}.times`, `must be a whole number from 1 to ${MAX_TIMES}, got ${JSON.stringify(times)}`);
        }
        bounds.times = times;
    }
    return bounds;
}

/**
 * Runs one kind's search for the next run inside the schedule's bounds:
 * - nothing once `times` occurrences have happened (`cursor.count`) or `until` has passed;
 * - cron and window searches start at `from` when the cursor is before it (an interval handles `from` itself,
 *   because its first run is exactly at `from`);
 * - a result after `until` means there are no more runs.
 */
export function nextWithinBounds(
    schedule: BoundedSchedule,
    cursor: ScheduleCursor,
    search: (cursor: ScheduleCursor) => number | null
): number | null {
    const { from, until, times } = schedule;
    if ((times !== undefined && (cursor.count ?? 0) >= times) || (until !== undefined && cursor.after >= until)) {
        return null;
    }
    const start =
        from !== undefined && schedule.kind !== 'interval' && cursor.after < from - 1 ? { ...cursor, after: from - 1 } : cursor;
    const next = search(start);
    return next === null || (until !== undefined && next > until) ? null : next;
}

/** Whether an instant lies within `from` and `until` (both inclusive). `times` can't be judged without the count. */
export function withinBounds(schedule: BoundedSchedule, ms: number): boolean {
    return (schedule.from === undefined || ms >= schedule.from) && (schedule.until === undefined || ms <= schedule.until);
}
