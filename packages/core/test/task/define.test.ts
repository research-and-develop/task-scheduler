import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { defineTask, taskName } from '../../src/task/define.ts';
import { normalizeTask } from '../../src/task/normalize.ts';
import { makeScheduler } from '../helpers/scheduler.ts';

describe('defineTask', () => {
    it('returns the definition itself', () => {
        const definition = { name: 'load', schedule: { every: '5m' }, action: () => 1 } as const;
        expect(defineTask(definition)).toBe(definition);
    });

    it('after takes refs, or a mix of refs and names; the trigger keeps names', () => {
        const load = defineTask({ name: 'load', schedule: { every: '5m' }, action: () => 1 });
        expect(normalizeTask({ name: 'save', after: load, action: () => 1 }).trigger).toMatchObject({ parents: ['load'], fanIn: false });
        expect(normalizeTask({ name: 'report', after: [load, 'other'], action: () => 1 }).trigger).toMatchObject({
            parents: ['load', 'other'],
            fanIn: true
        });
    });

    it('rejects an after entry that is neither a name nor a ref', () => {
        expect(() => normalizeTask({ name: 'x', after: { name: 5 } as never, action: () => 1 })).toThrow(
            expect.objectContaining({ code: ErrorCode.INVALID_TASK, message: expect.stringMatching(/"after" must name other tasks/) })
        );
    });

    it('taskName reads a name or a ref and leaves anything else for the caller to reject', () => {
        expect(taskName('a')).toBe('a');
        expect(taskName({ name: 'b' })).toBe('b');
        expect(taskName({ name: 1 })).toEqual({ name: 1 });
    });
});

describe('refs in the scheduler', () => {
    it('add() takes refs, children get the parent result, and every task method takes a ref', async () => {
        const { scheduler, clock } = makeScheduler();
        const seen: unknown[] = [];
        const load = defineTask({ name: 'load', schedule: { every: '1d' }, action: () => ({ usd: 1.1 }) });
        const save = defineTask({ name: 'save', after: load, overlap: 'queue', action: ctx => void seen.push(ctx.input?.usd) });
        scheduler.add(load).add(save);
        await scheduler.start();

        await scheduler.trigger(load);
        await scheduler.trigger(save, { input: { usd: 2 } });
        await clock.flush();
        expect(seen).toEqual([1.1, 2]);

        expect(scheduler.get(save)?.name).toBe('save');
        scheduler.pause(save);
        expect(scheduler.get(save)?.status).toBe('paused');
        scheduler.resume(save);
        expect(scheduler.update(save, { timeout: '5s' }).timeoutMs).toBe(5000);
        scheduler.remove(save);
        expect(scheduler.get('save')).toBeUndefined();
    });

    it('a ref to a task that was never added is an unknown task', async () => {
        const { scheduler } = makeScheduler();
        await scheduler.start();
        const ghost = defineTask({ name: 'ghost', schedule: { every: '1d' }, action: () => 1 });
        expect(() => scheduler.pause(ghost)).toThrow(expect.objectContaining({ code: ErrorCode.UNKNOWN_TASK }));
        await expect(scheduler.trigger(ghost)).rejects.toMatchObject({ code: ErrorCode.UNKNOWN_TASK });
    });

    it('update() keeps a ref in after when the patch touches something else', async () => {
        const { scheduler } = makeScheduler();
        const load = defineTask({ name: 'load', schedule: { every: '1d' }, action: () => 1 });
        scheduler.add(load).add(defineTask({ name: 'save', after: load, action: () => 1 }));
        await scheduler.start();
        expect(scheduler.update('save', { group: 'g' }).trigger).toMatchObject({ kind: 'after', parents: ['load'] });
    });
});
