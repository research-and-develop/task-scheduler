import { mathRandom, type Random } from '../time/random.ts';
import { assertNever, invariant } from '../util/invariant.ts';
import { nextCron } from './next-cron.ts';
import { nextInterval } from './next-interval.ts';
import { nextOnce } from './next-once.ts';
import { nextWindow } from './next-window.ts';
import { parseSchedule } from './parse.ts';
import type { Schedule, ScheduleCursor, ScheduleEnv, ScheduleInput } from './types.ts';

/**
 * The next run of a canonical schedule, as epoch ms strictly after `cursor.after`, or `null`
 * when it will never run again. Pure: same inputs (and random values) give the same answer,
 * and nothing passed in is modified.
 */
export function nextRunAt(schedule: Schedule, cursor: ScheduleCursor, env: ScheduleEnv): number | null {
    let next: number | null;
    switch (schedule.kind) {
        case 'once':
            next = nextOnce(schedule, cursor);
            break;
        case 'interval':
            next = nextInterval(schedule, cursor);
            break;
        case 'cron':
            next = nextCron(schedule, cursor);
            break;
        case 'window':
            next = nextWindow(schedule, cursor, env);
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
 */
export function nextRun(schedule: ScheduleInput, options: NextRunOptions = {}): Date | null {
    const after = (options.after ?? new Date()).getTime();
    const cursor: ScheduleCursor =
        options.last === undefined ? { after } : { after, last: options.last.getTime() };
    const next = nextRunAt(parseSchedule(schedule), cursor, { random: options.random ?? mathRandom });
    return next === null ? null : new Date(next);
}
