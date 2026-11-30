import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { makeScheduler } from '../helpers/scheduler.ts';

describe('trigger(name, { args, input })', () => {
    it('args replaces ctx.args for this run only', async () => {
        const { scheduler } = makeScheduler();
        const seen: unknown[] = [];
        scheduler.add({ name: 'job', schedule: { every: '1h' }, args: { to: 'ops' }, action: ctx => void seen.push(ctx.args) });
        await scheduler.start();
        await scheduler.trigger('job', { args: { to: 'me' } });
        await scheduler.trigger('job');
        expect(seen).toEqual([{ to: 'me' }, { to: 'ops' }]);
    });

    it('a key that is present overrides, even as undefined; a missing key does not', async () => {
        const { scheduler } = makeScheduler();
        const seen: unknown[] = [];
        scheduler.add({ name: 'job', schedule: { every: '1h' }, args: 'default', action: ctx => void seen.push(ctx.args) });
        await scheduler.start();
        await scheduler.trigger('job', { args: undefined });
        await scheduler.trigger('job', {});
        expect(seen).toEqual([undefined, 'default']);
    });

    it('input sets ctx.input of a dependent task, to replay it by hand; ctx.chain is empty', async () => {
        const { scheduler } = makeScheduler();
        const seen: unknown[] = [];
        scheduler
            .add({ name: 'load', schedule: { every: '1h' }, action: () => 'fresh' })
            .add({ name: 'save', after: 'load', action: ctx => void seen.push([ctx.input, ctx.chain.length, ctx.run.trigger]) });
        await scheduler.start();
        await scheduler.trigger('save', { input: 'replayed rows' });
        expect(seen).toEqual([['replayed rows', 0, 'manual']]);
    });

    it('the overrides survive retries and queueing', async () => {
        const { scheduler, clock } = makeScheduler();
        const seen: unknown[] = [];
        let attempts = 0;
        scheduler.add({
            name: 'job',
            after: 'other',
            retry: { attempts: 2, delay: '1s' },
            overlap: 'queue',
            action: ctx => {
                seen.push([ctx.args, ctx.input, ctx.run.attempt]);
                if (++attempts === 1) throw new Error('flaky');
            }
        });
        scheduler.add({ name: 'other', schedule: { every: '1d' }, action: () => 1 });
        await scheduler.start();
        const first = scheduler.trigger('job', { args: 'a1', input: 'i1' });
        const second = scheduler.trigger('job', { args: 'a2', input: 'i2' }); // queued behind the first
        await clock.advance('5s');
        await Promise.all([first, second]);
        expect(seen).toEqual([
            ['a1', 'i1', 1],
            ['a1', 'i1', 2],
            ['a2', 'i2', 1]
        ]);
    });

    it.each<[unknown, RegExp]>([
        ['args', /must be an object like \{ args, input \}, got "args"/],
        [null, /must be an object/],
        [[1], /must be an object/],
        [{ arg: 1 }, /unknown trigger option "arg"; use "args" or "input"/],
        [{ input: 1 }, /"input" only applies to tasks with "after"/]
    ])('rejects %j with INVALID_ARGUMENT', async (options, message) => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'job', schedule: { every: '1h' }, action: () => 1 });
        await scheduler.start();
        await expect(scheduler.trigger('job', options as never)).rejects.toThrow(message);
        await expect(scheduler.trigger('job', options as never)).rejects.toMatchObject({ code: ErrorCode.INVALID_ARGUMENT, task: 'job' });
    });
});
