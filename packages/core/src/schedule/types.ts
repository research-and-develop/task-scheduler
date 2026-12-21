import type { DurationInput } from '../time/duration.ts';
import type { Random } from '../time/random.ts';

/** 0 = Sunday ... 6 = Saturday, matching Date#getDay. The only day numbering used internally. */
export type DayOfWeek = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type DayName = 'Sunday' | 'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday';

/**
 * Days of the week. Strings take comma-separated full, 3-letter or 2-letter names
 * (any case), ranges (`'Mon-Fri'`), numbers 0-7 (0 and 7 are Sunday), `'*'`, `'weekdays'` or `'weekends'`.
 */
export type DaysInput = string | readonly (DayName | string | number)[];

/** A cron-like field: a number, a list of numbers, or a string with `*`, lists, ranges and steps (`'0,30'`, `'9-17'`, `'*\/15'`). */
export type FieldInput = number | string | readonly number[];

/** Which occurrence of the weekday in `days` within the month: 1 to 5, `'last'`, or a list of those. */
export type NthInput = 1 | 2 | 3 | 4 | 5 | 'last' | readonly (1 | 2 | 3 | 4 | 5 | 'last')[];

export type MonthName =
    | 'January' | 'February' | 'March' | 'April' | 'May' | 'June'
    | 'July' | 'August' | 'September' | 'October' | 'November' | 'December';

/**
 * Months, 1 = January. Like a `FieldInput`, but names work too: full or 3-letter, any case,
 * in lists and ranges (`'Jan-Mar'`, `'jan,jul'`, `['March', 9]`).
 */
export type MonthsInput = number | string | readonly (MonthName | string | number)[];

/**
 * Limits on a repeating schedule, in canonical form. Each is left out when not set, so a schedule without
 * them serialises exactly as before they existed.
 */
export interface ScheduleBounds {
    /** No run before this instant, epoch ms (inclusive). */
    readonly from?: number;
    /** No run after this instant, epoch ms (inclusive). */
    readonly until?: number;
    /** At most this many runs from the schedule; startup and manual runs don't count. */
    readonly times?: number;
}

/**
 * Limits on a repeating schedule (every form except `{ at }`).
 *
 * `from` and `until` take a Date, epoch ms or an ISO string. A date-time string without an offset is local
 * time. A date-only string (`'2026-12-24'`) is local midnight for `from` and the end of that local day for
 * `until`. Both ends are inclusive. `times` counts on across restarts with a state store (`FileStore`);
 * without one it is counted per process, and a restart counts from 0 again.
 */
export interface BoundsInput {
    /** No run before this. */
    readonly from?: Date | string | number;
    /** No run after this. An `until` already past is not an error: the schedule simply has no more runs. */
    readonly until?: Date | string | number;
    /** Stop after this many runs from the schedule, 1 to 1,000,000. Startup and manual runs don't count. */
    readonly times?: number;
}

/** Canonical, validated schedule. Produced by `parseSchedule`; every other form is converted to this. */
export type Schedule =
    | {
          /** Runs once, at epoch-ms `at`. */
          readonly kind: 'once';
          readonly at: number;
      }
    | ({
          /** Runs every `everyMs` milliseconds, measured from when the previous run finished. */
          readonly kind: 'interval';
          readonly everyMs: number;
      } & ScheduleBounds)
    | ({
          /**
           * Runs at every local wall-clock time whose fields all match (including both day fields,
           * unlike classic cron). Lists are sorted and unique.
           */
          readonly kind: 'cron';
          readonly seconds: readonly number[];
          readonly minutes: readonly number[];
          readonly hours: readonly number[];
          /** 1-31, and -31 to -1 counted from the end of the month (-1 is the last day). Negatives sort first. */
          readonly daysOfMonth: readonly number[];
          /** 1-12, 1 = January. */
          readonly months: readonly number[];
          readonly daysOfWeek: readonly DayOfWeek[];
      } & ScheduleBounds)
    | ({
          /**
           * Runs once per window, at a random second between `startSec` and `endSec` (local seconds of day, inclusive).
           * `endSec < startSec` means the window ends on the next day; `daysOfWeek` are the days it starts on.
           */
          readonly kind: 'window';
          readonly startSec: number;
          readonly endSec: number;
          readonly daysOfWeek: readonly DayOfWeek[];
      } & ScheduleBounds);

/** The friendly ways to write a schedule, plus the canonical form itself. */
export type ScheduleInput =
    | Schedule
    /** One-off run at a Date, ISO string or epoch ms. */
    | { readonly at: Date | string | number }
    /** Fixed delay between runs, e.g. `{ every: '5m' }`. */
    | ({ readonly every: DurationInput } & BoundsInput)
    /**
     * Cron-like. Fields finer than the finest one given default to their minimum, coarser ones to every value:
     * `{ hours: 9 }` is 09:00:00 daily, `{ minutes: '*\/15' }` is every quarter hour at second 0,
     * `{ months: 'Jan' }` is January 1st at midnight. Every given field must match, so
     * `{ days: 'Mon', daysOfMonth: '1-7' }` is the first Monday of each month.
     *
     * `daysOfMonth` also counts from the end of the month: `'L'` or `-1` is the last day, `'L-2'` or `-3`
     * two days before it. `nth` picks occurrences of the single weekday in `days`:
     * `{ days: 'Fri', nth: 'last', hours: 17 }` is the last Friday of each month at 17:00.
     */
    | ({
          readonly months?: MonthsInput;
          readonly daysOfMonth?: FieldInput;
          readonly days?: DaysInput;
          readonly nth?: NthInput;
          readonly hours?: FieldInput;
          readonly minutes?: FieldInput;
          readonly seconds?: FieldInput;
      } & BoundsInput)
    /**
     * A cron expression: 5 fields (minute hour day-of-month month day-of-week) or 6 with seconds first,
     * or a macro (`@hourly`, `@daily`, `@weekly`, `@monthly`, `@yearly`). Names work for months and days.
     * Day-of-month takes `L` and `L-n`; day-of-week takes `FRI#3` (third Friday) and `FRI#L` (last Friday).
     */
    | ({ readonly cron: string } & BoundsInput)
    /**
     * A random time inside a daily window, e.g. `{ between: '09:00-11:30', days: 'weekdays' }`. A window may cross
     * midnight: `{ between: '22:00-02:00', days: 'Fri' }` is Friday night into Saturday.
     */
    | ({ readonly between: string; readonly days?: DaysInput } & BoundsInput);

/** Where the search for the next run starts. */
export interface ScheduleCursor {
    /** The result must be strictly after this epoch-ms instant. */
    readonly after: number;
    /** When the previous occurrence was scheduled for, if any. Windows use it to run once per window. */
    readonly last?: number;
    /** How many occurrences the schedule has had so far, for `times`. Default 0. */
    readonly count?: number;
}

export interface ScheduleEnv {
    readonly random: Random;
}
