import type { TaskTrigger } from './types.ts';

/**
 * A key for what triggers a task, leaving out the schedule's bounds (`from`, `until`, `times`): its
 * schedule, or its parents, fan-in and `when`. Equal keys mean the same trigger. Built from the
 * normalized definition, so the same code gives the same key in every process.
 */
export function triggerKey(trigger: TaskTrigger): string {
    if (trigger.kind === 'after') {
        return JSON.stringify(['after', trigger.parents, trigger.fanIn, trigger.when]);
    }
    const { from: _from, until: _until, times: _times, ...rest } = trigger.schedule as BoundedSchedule;
    return JSON.stringify(['schedule', rest]);
}

/** A key for the schedule's bounds alone. Empty for a task with `after`, which has none. */
export function boundsKey(trigger: TaskTrigger): string {
    if (trigger.kind === 'after') return '';
    const { from, until, times } = trigger.schedule as BoundedSchedule;
    return JSON.stringify([from, until, times]);
}

interface BoundedSchedule {
    readonly from?: number;
    readonly until?: number;
    readonly times?: number;
}
