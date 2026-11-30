import { describeSchedule } from '../schedule/describe.ts';
import type { TaskTrigger } from './types.ts';

/** "a", "a and b", "a, b and c" (or "or"). */
function listNames(names: readonly string[], word: 'and' | 'or'): string {
    return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} ${word} ${names.at(-1)}`;
}

/**
 * A short English description of what triggers a task, for listings and logs:
 * - a schedule: `describeSchedule`'s words, plus ", and at startup" with `runOnStart`;
 * - `after`: "after load", "after load and save" (all of them), "after load (when it failed)",
 *   "after load or save (when one fails)", "after load (whatever the outcome)".
 */
export function describeTrigger(trigger: TaskTrigger): string {
    if (trigger.kind === 'schedule') {
        return `${describeSchedule(trigger.schedule)}${trigger.runOnStart ? ', and at startup' : ''}`;
    }
    const { parents, when } = trigger;
    if (when === 'failed') {
        return parents.length === 1 ? `after ${parents[0]} (when it failed)` : `after ${listNames(parents, 'or')} (when one fails)`;
    }
    const after = `after ${listNames(parents, 'and')}`;
    return when === 'finished' ? `${after} (whatever the outcome)` : after;
}
