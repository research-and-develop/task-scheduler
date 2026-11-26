import type { Schedule, ScheduleCursor } from './types.ts';

/** Elapsed-time schedule: the next run is `everyMs` after the cursor. Pure milliseconds; DST doesn't apply. */
export function nextInterval(schedule: Extract<Schedule, { kind: 'interval' }>, cursor: ScheduleCursor): number {
    return cursor.after + schedule.everyMs;
}
