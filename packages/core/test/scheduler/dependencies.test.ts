import { describe, expect, it, vi } from 'vitest';
import type { ActionContext } from '../../src/task/types.ts';
import { deferred, makeScheduler } from '../helpers/scheduler.ts';

describe('dependent tasks (after)', () => {
    it('run after the parent succeeds, with its result as input', async () => {
        const { scheduler, clock } = makeScheduler();
        const child = vi.fn((ctx: ActionContext) => `child saw ${String(ctx.input)}`);
        scheduler
            .add({ name: 'parent', schedule: { every: '1m' }, runOnStart: true, action: () => 'Parent Done' })
            .add({ name: 'child', after: 'parent', action: child });
        await scheduler.start();
        await clock.flush();
        expect(child).toHaveBeenCalledTimes(1);
        const ctx = child.mock.calls[0]![0];
        expect(ctx.input).toBe('Parent Done');
        expect(ctx.run.trigger).toBe('dependency');
        const [childRun] = (await scheduler.history({ task: 'child' })).runs;
        const [parentRun] = (await scheduler.history({ task: 'parent' })).runs;
        expect(childRun?.parentRunIds).toEqual([parentRun?.id]);
    });

    it('get no timer of their own and only run through their parent', async () => {
        const { scheduler, clock } = makeScheduler();
        const child = vi.fn();
        scheduler.add({ name: 'parent', schedule: { every: '1m' }, action: () => 1 }).add({ name: 'child', after: 'parent', action: child });
        await scheduler.start();
        expect(scheduler.get('child')).not.toHaveProperty('nextRunAt');
        expect(clock.pendingTimers()).toBe(1);
        await clock.advance('3m');
        expect(child).toHaveBeenCalledTimes(3);
    });

    it('do not run when the parent fails (throw or returned Error), and report the skip', async () => {
        const { scheduler, clock } = makeScheduler();
        const child = vi.fn();
        const skipped = vi.fn();
        scheduler.on('run:skipped', skipped);
        scheduler
            .add({ name: 'parent', schedule: { every: '1m' }, runOnStart: true, action: () => new Error('Parent Failed') })
            .add({ name: 'child', after: 'parent', action: child });
        await scheduler.start();
        await clock.flush();
        expect(child).not.toHaveBeenCalled();
        expect(scheduler.get('child')).toMatchObject({ status: 'idle', runCount: 0 });
        expect(skipped).toHaveBeenCalledWith(expect.objectContaining({ task: 'child', reason: 'parent-failed' }));
    });

    it('build the execution chain, nearest parent first', async () => {
        const { scheduler, clock } = makeScheduler();
        let seen: ActionContext | undefined;
        scheduler
            .add({ name: 'grandparent', schedule: { every: '1m' }, runOnStart: true, action: () => 'Grandparent' })
            .add({ name: 'parent', after: 'grandparent', action: () => 'Parent' })
            .add({ name: 'child', after: 'parent', action: ctx => void (seen = ctx) });
        await scheduler.start();
        await clock.flush();
        expect(seen?.chain.map(link => [link.task, link.result])).toEqual([
            ['parent', 'Parent'],
            ['grandparent', 'Grandparent']
        ]);
    });

    it('fan out to every child', async () => {
        const { scheduler, clock } = makeScheduler();
        const ran: string[] = [];
        scheduler
            .add({ name: 'root', schedule: { every: '1m' }, runOnStart: true, action: () => 'x' })
            .add({ name: 'left', after: 'root', action: () => void ran.push('left') })
            .add({ name: 'right', after: 'root', action: () => void ran.push('right') });
        await scheduler.start();
        await clock.flush();
        expect(ran.sort()).toEqual(['left', 'right']);
    });

    it('skip a child whose previous run is still going (overlap)', async () => {
        const { scheduler, clock } = makeScheduler();
        const release = deferred();
        const child = vi.fn(() => release.promise);
        const skipped = vi.fn();
        scheduler.on('run:skipped', skipped);
        scheduler
            .add({ name: 'parent', schedule: { every: '1s' }, action: () => 1 })
            .add({ name: 'child', after: 'parent', action: child });
        await scheduler.start();
        await clock.advance('3s');
        expect(child).toHaveBeenCalledTimes(1);
        expect(skipped).toHaveBeenCalledTimes(2);
        expect(skipped).toHaveBeenCalledWith(expect.objectContaining({ task: 'child', reason: 'overlap' }));
        release.resolve();
        await clock.advance('1s');
        expect(child).toHaveBeenCalledTimes(2);
    });

    it('a parent running again does not change the chain an earlier child run sees', async () => {
        const { scheduler, clock } = makeScheduler();
        const chains: unknown[] = [];
        let n = 0;
        scheduler
            .add({ name: 'parent', schedule: { every: '1s' }, action: () => ++n })
            .add({
                name: 'child',
                after: 'parent',
                action: async ctx => {
                    await new Promise(resolve => setImmediate(resolve));
                    chains.push(ctx.chain[0]?.result);
                }
            });
        await scheduler.start();
        await clock.advance('2s');
        expect(chains).toEqual([1, 2]);
    });
});
