import type { Random } from '../time/random.ts';
import { nextRunAt } from './next-run.ts';
import type { Schedule, ScheduleCursor, ScheduleEnv } from './types.ts';

/** The largest number below 1: a window's random pick becomes its latest second. */
const LATEST: Random = () => 1 - 2 ** -53;

/**
 * The first occurrence of a schedule that was missed: strictly after `cursor.after`, at or before `now`.
 * Null if none. One `nextRunAt` call, so it is bounded, and it can throw NO_NEXT_RUN as that can.
 * `from`, `until` and `times` (with `cursor.count`) apply as for planning.
 *
 * A window counts as missed only once it has fully passed: the search asks for the window's latest
 * second, which is also the time reported and run for it, so a catch-up run stays inside its window.
 * A window still open at `now` isn't missed; planning picks a time in what is left of it.
 *
 * For an `every` schedule, `cursor.after` is where the countdown started: it is missed when the
 * countdown ran out at or before `now`.
 */
export function firstMissed(schedule: Schedule, cursor: ScheduleCursor, now: number, env: ScheduleEnv): number | null {
    const next = nextRunAt(schedule, cursor, schedule.kind === 'window' ? { random: LATEST } : env);
    return next !== null && next <= now ? next : null;
}
