import type { Schedule, ScheduleCursor } from './types.ts';

/**
 * Elapsed-time schedule: the next run is `everyMs` after the cursor. Pure milliseconds; DST doesn't apply.
 * Before `from`, the next run is exactly at `from`; a `from` in the past has no effect.
 */
export function nextInterval(schedule: Extract<Schedule, { kind: 'interval' }>, cursor: ScheduleCursor): number {
    return schedule.from !== undefined && cursor.after < schedule.from ? schedule.from : cursor.after + schedule.everyMs;
}
