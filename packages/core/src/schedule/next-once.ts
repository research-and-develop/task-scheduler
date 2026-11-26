import type { Schedule, ScheduleCursor } from './types.ts';

/** A one-off schedule has a next run only while its time is still ahead. */
export function nextOnce(schedule: Extract<Schedule, { kind: 'once' }>, cursor: ScheduleCursor): number | null {
    return schedule.at > cursor.after ? schedule.at : null;
}
