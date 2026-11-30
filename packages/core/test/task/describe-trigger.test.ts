import { describe, expect, it } from 'vitest';
import { describeTrigger } from '../../src/task/describe-trigger.ts';
import { normalizeTask } from '../../src/task/normalize.ts';
import type { TaskDefinition } from '../../src/task/types.ts';

const action = () => 1;
const trigger = (definition: Omit<TaskDefinition, 'name' | 'action'>) =>
    normalizeTask({ name: 't', action, ...definition } as TaskDefinition).trigger;

describe('describeTrigger', () => {
    it.each<[Omit<TaskDefinition, 'name' | 'action'>, string]>([
        [{ schedule: { every: '5m' } }, 'every 5 minutes'],
        [{ schedule: { every: '5m' }, runOnStart: true }, 'every 5 minutes, and at startup'],
        [{ schedule: { days: 'Fri', nth: 'last', hours: 17 } }, 'at 17:00 on the last Friday of the month'],
        [{ after: 'load' }, 'after load'],
        [{ after: ['load', 'save'] }, 'after load and save'],
        [{ after: ['a', 'b', 'c'] }, 'after a, b and c'],
        [{ after: 'load', when: 'failed' }, 'after load (when it failed)'],
        [{ after: ['load', 'save'], when: 'failed' }, 'after load or save (when one fails)'],
        [{ after: 'load', when: 'finished' }, 'after load (whatever the outcome)'],
        [{ after: ['load', 'save'], when: 'finished' }, 'after load and save (whatever the outcome)']
    ])('%j → %s', (definition, expected) => {
        expect(describeTrigger(trigger(definition))).toBe(expected);
    });
});
