import { mathRandom, type Random } from '../time/random.ts';
import { assertNever, invariant } from '../util/invariant.ts';
import { nextWithinBounds } from './bounds.ts';
import { nextCron } from './next-cron.ts';
import { nextInterval } from './next-interval.ts';
import { nextOnce } from './next-once.ts';
import { nextWindow } from './next-window.ts';
import { parseSchedule } from './parse.ts';
import type { Schedule, ScheduleCursor, ScheduleEnv, ScheduleInput } from './types.ts';

/**
 * The next run of a canonical schedule, as epoch ms strictly after `cursor.after`, or `null`
 * when it will never run again: a one-off time has passed, or the bounds (`from`, `until`, `times`
 * with `cursor.count`) leave no more runs. Pure: same inputs (and random values) give the same
 * answer, and nothing passed in is modified.
 */
export function nextRunAt(schedule: Schedule, cursor: ScheduleCursor, env: ScheduleEnv): number | null {
    let next: number | null;
    switch (schedule.kind) {
        case 'once':
            next = nextOnce(schedule, cursor);
            break;
        case 'interval':
            next = nextWithinBounds(schedule, cursor, start => nextInterval(schedule, start));
            break;
        case 'cron':
            next = nextWithinBounds(schedule, cursor, start => nextCron(schedule, start));
            break;
        case 'window':
            next = nextWithinBounds(schedule, cursor, start => nextWindow(schedule, start, env));
            break;
        default:
            return assertNever(schedule, 'Unknown schedule kind');
    }
    invariant(next === null || next > cursor.after, `next run ${next} is not after ${cursor.after} for ${schedule.kind} schedule`);
    return next;
}

export interface NextRunOptions {
    /** Find the first run strictly after this. Default: now. */
    after?: Date;
    /** When the previous run was scheduled for; windows use it to run once per window. */
    last?: Date;
    /** Random source for window schedules. Default: Math.random. */
    random?: Random;
}

/**
 * Previews when a schedule runs next, e.g. `nextRun({ hours: 9, days: 'weekdays' })`.
 * Returns `null` if it never runs again. Throws `ScheduleError` for an invalid schedule.
 * `times` counts from here: the preview assumes no runs have happened yet.
 */
export function nextRun(schedule: ScheduleInput, options: NextRunOptions = {}): Date | null {
    const after = (options.after ?? new Date()).getTime();
    const cursor: ScheduleCursor =
        options.last === undefined ? { after } : { after, last: options.last.getTime() };
    const next = nextRunAt(parseSchedule(schedule), cursor, { random: options.random ?? mathRandom });
    return next === null ? null : new Date(next);
}

/** The most dates `nextRuns` returns in one call. */
export const MAX_PREVIEW_RUNS = 1000;

/**
 * Previews the next `count` runs of a schedule (1 to 1000), e.g. `nextRuns({ cron: '0 9 * * Mon' }, 5)`.
 * Stops early if the schedule ends (`until`, `times`). `every` schedules assume each run takes no time.
 * Throws `ScheduleError` for an invalid schedule.
 */
export function nextRuns(schedule: ScheduleInput, count: number, options: NextRunOptions = {}): Date[] {
    if (!Number.isInteger(count) || count < 1 || count > MAX_PREVIEW_RUNS) {
        throw new RangeError(`count must be a whole number from 1 to ${MAX_PREVIEW_RUNS}, got ${count}`);
    }
    const parsed = parseSchedule(schedule);
    const random = options.random ?? mathRandom;
    let after = (options.after ?? new Date()).getTime();
    let last = options.last?.getTime();
    const runs: Date[] = [];
    for (let next: number | null = 0; runs.length < count && next !== null; ) {
        const count = runs.length;
        next = nextRunAt(parsed, last === undefined ? { after, count } : { after, last, count }, { random });
        if (next !== null) {
            runs.push(new Date(next));
            after = next;
            last = next;
        }
    }
    return runs;
}
