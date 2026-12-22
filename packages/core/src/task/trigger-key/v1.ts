import type { Schedule } from '../../schedule/types.ts';
import { assertNever } from '../../util/invariant.ts';
import type { TaskTrigger } from '../types.ts';

/**
 * Version 1 of the trigger and bounds keys, as stored. Released keys never change: the same trigger must give
 * the same text in every later version, or every task's schedule counts start over at an upgrade.
 *
 * A key is a kind, then `;name=value` segments in the order written here. Numbers are decimal and lists are
 * comma-joined. A field added to a schedule later gets a segment only when it is set, so the keys of schedules
 * without it stay the same. `;`, `=` and `,` can't occur in a value: task names don't allow them.
 */
export function triggerKeyV1(trigger: TaskTrigger): string {
    if (trigger.kind === 'schedule') {
        const { kind: _kind, schedule, runOnStart: _runOnStart, ...rest } = trigger;
        allWritten(rest);
        return scheduleKey(schedule);
    }
    const { kind: _kind, parents, when, fanIn, ...rest } = trigger;
    allWritten(rest);
    // Sorted: the order of the parents doesn't change when the task runs.
    return `after;parents=${[...parents].sort().join(',')};when=${when}${fanIn ? ';fanIn=1' : ''}`;
}

/** The schedule's `from`, `until` and `times`. Empty for a task with `after`, which has none. */
export function boundsKeyV1(trigger: TaskTrigger): string {
    if (trigger.kind === 'after') return '';
    if (trigger.schedule.kind === 'once') return 'bounds';
    const { from, until, times } = trigger.schedule;
    return `bounds${optional('from', from)}${optional('until', until)}${optional('times', times)}`;
}

function scheduleKey(schedule: Schedule): string {
    switch (schedule.kind) {
        case 'once': {
            const { kind: _kind, at, ...rest } = schedule;
            allWritten(rest);
            return `once;at=${at}`;
        }
        case 'interval': {
            const { kind: _kind, everyMs, from: _from, until: _until, times: _times, ...rest } = schedule;
            allWritten(rest);
            return `every;ms=${everyMs}`;
        }
        case 'cron': {
            const {
                kind: _kind, seconds, minutes, hours, daysOfMonth, months, daysOfWeek,
                from: _from, until: _until, times: _times, ...rest
            } = schedule;
            allWritten(rest);
            return `cron;s=${seconds.join()};m=${minutes.join()};h=${hours.join()};dom=${daysOfMonth.join()};mon=${months.join()};dow=${daysOfWeek.join()}`;
        }
        case 'window': {
            const { kind: _kind, startSec, endSec, daysOfWeek, from: _from, until: _until, times: _times, ...rest } = schedule;
            allWritten(rest);
            return `window;start=${startSec};end=${endSec};dow=${daysOfWeek.join()}`;
        }
        default:
            return assertNever(schedule);
    }
}

const optional = (name: string, value: number | undefined) => (value === undefined ? '' : `;${name}=${value}`);

/** Compiles only if every field was taken out: a field added to a trigger must be written into its key above. */
function allWritten(_rest: Readonly<Record<PropertyKey, never>>): void {}
