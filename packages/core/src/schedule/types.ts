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

/** Canonical, validated schedule. Produced by `parseSchedule`; every other form is converted to this. */
export type Schedule =
    | {
          /** Runs once, at epoch-ms `at`. */
          readonly kind: 'once';
          readonly at: number;
      }
    | {
          /** Runs every `everyMs` milliseconds, measured from when the previous run finished. */
          readonly kind: 'interval';
          readonly everyMs: number;
      }
    | {
          /** Runs at every local wall-clock time whose fields all match. Lists are sorted and unique. */
          readonly kind: 'cron';
          readonly seconds: readonly number[];
          readonly minutes: readonly number[];
          readonly hours: readonly number[];
          readonly daysOfWeek: readonly DayOfWeek[];
      }
    | {
          /** Runs once per window, at a random second between `startSec` and `endSec` (local seconds of day, inclusive). */
          readonly kind: 'window';
          readonly startSec: number;
          readonly endSec: number;
          readonly daysOfWeek: readonly DayOfWeek[];
      };

/** The friendly ways to write a schedule, plus the canonical form itself. */
export type ScheduleInput =
    | Schedule
    /** One-off run at a Date, ISO string or epoch ms. */
    | { readonly at: Date | string | number }
    /** Fixed delay between runs, e.g. `{ every: '5m' }`. */
    | { readonly every: DurationInput }
    /**
     * Cron-like. Fields finer than the finest one given default to 0, coarser ones to every value:
     * `{ hours: 9 }` is 09:00:00 daily, `{ minutes: '*\/15' }` is every quarter hour at second 0.
     */
    | {
          readonly days?: DaysInput;
          readonly hours?: FieldInput;
          readonly minutes?: FieldInput;
          readonly seconds?: FieldInput;
      }
    /** A random time inside a daily window, e.g. `{ between: '09:00-11:30', days: 'weekdays' }`. */
    | { readonly between: string; readonly days?: DaysInput };

/** Where the search for the next run starts. */
export interface ScheduleCursor {
    /** The result must be strictly after this epoch-ms instant. */
    readonly after: number;
    /** When the previous occurrence was scheduled for, if any. Windows use it to run once per window. */
    readonly last?: number;
}

export interface ScheduleEnv {
    readonly random: Random;
}
