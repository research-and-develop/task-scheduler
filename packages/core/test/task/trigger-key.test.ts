import { describe, expect, it } from 'vitest';
import { normalizeTask } from '../../src/task/normalize.ts';
import { boundsKey, triggerKey } from '../../src/task/trigger-key.ts';
import type { TaskDefinition } from '../../src/task/types.ts';

const trigger = (definition: Omit<TaskDefinition, 'name' | 'action'>) =>
    normalizeTask({ name: 'job', action: () => 1, ...definition } as TaskDefinition).trigger;

describe('triggerKey and boundsKey', () => {
    it('give equal keys for the same trigger written differently', () => {
        expect(triggerKey(trigger({ schedule: { every: '5m' } }))).toBe(triggerKey(trigger({ schedule: { every: 300_000 } })));
        expect(triggerKey(trigger({ schedule: { cron: '0 9 * * *' } }))).toBe(triggerKey(trigger({ schedule: { hours: 9 } })));
    });

    it('leave the bounds out of the trigger key and put them in the bounds key', () => {
        const plain = trigger({ schedule: { every: '5m' } });
        const bounded = trigger({ schedule: { every: '5m', times: 3, until: new Date(Date.UTC(2030, 0, 1)) } });
        expect(triggerKey(bounded)).toBe(triggerKey(plain));
        expect(boundsKey(bounded)).not.toBe(boundsKey(plain));
    });

    it('change with the schedule, the trigger kind, the parents or when', () => {
        const keys = [
            trigger({ schedule: { every: '5m' } }),
            trigger({ schedule: { every: '1m' } }),
            trigger({ schedule: { hours: 9 } }),
            trigger({ after: 'a' }),
            trigger({ after: ['a', 'b'] }),
            trigger({ after: 'a', when: 'failed' })
        ].map(triggerKey);
        expect(new Set(keys).size).toBe(keys.length);
    });

    it('gives a task with after an empty bounds key', () => {
        expect(boundsKey(trigger({ after: 'a' }))).toBe('');
    });
});
