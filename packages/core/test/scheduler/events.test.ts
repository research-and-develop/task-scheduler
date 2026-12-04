import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { makeScheduler } from '../helpers/scheduler.ts';

describe('events and logging', () => {
    it('emits lifecycle, task and run events in order', async () => {
        const { scheduler, clock } = makeScheduler();
        const seen: string[] = [];
        for (const event of [
            'scheduler:started', 'scheduler:stopping', 'scheduler:stopped',
            'task:added', 'task:scheduled', 'run:started', 'run:finished', 'run:log'
        ] as const) {
            scheduler.on(event, () => void seen.push(event));
        }
        scheduler.add({ name: 'a', schedule: { every: '1s' }, action: ctx => ctx.log('hello') });
        await scheduler.start();
        await clock.advance('1s');
        await scheduler.stop();
        expect(seen).toEqual([
            'task:added',
            'scheduler:started', 'task:scheduled',
            'run:started', 'run:log', 'run:finished', 'task:scheduled',
            'scheduler:stopping', 'scheduler:stopped'
        ]);
    });

    it('run:finished carries the complete record', async () => {
        const { scheduler, clock } = makeScheduler();
        const finished = vi.fn();
        scheduler.on('run:finished', finished);
        scheduler.add({ name: 'a', schedule: { every: '1s' }, action: () => new Error('bad') });
        await scheduler.start();
        await clock.advance('1s');
        expect(finished).toHaveBeenCalledWith(
            expect.objectContaining({ task: 'a', outcome: 'failure', exitCode: 1, error: expect.objectContaining({ message: 'bad' }) })
        );
    });

    it('on() returns an unsubscribe function', async () => {
        const { scheduler, clock } = makeScheduler();
        const listener = vi.fn();
        const off = scheduler.on('run:started', listener);
        scheduler.add({ name: 'a', schedule: { every: '1s' }, action: () => 1 });
        await scheduler.start();
        await clock.advance('1s');
        off();
        await clock.advance('1s');
        expect(listener).toHaveBeenCalledTimes(1);
    });

    it('a throwing listener is reported and does not break runs or other listeners', async () => {
        const { scheduler, clock, errors } = makeScheduler();
        const other = vi.fn();
        scheduler.on('run:started', () => {
            throw new Error('listener bug');
        });
        scheduler.on('run:started', other);
        scheduler.add({ name: 'a', schedule: { every: '1s' }, action: () => 1 });
        await scheduler.start();
        await clock.advance('1s');
        expect(other).toHaveBeenCalledTimes(1);
        expect((await scheduler.history()).runs[0]?.outcome).toBe('success');
        expect(errors[0]).toMatchObject({ code: ErrorCode.INTERNAL, message: expect.stringMatching(/"run:started" event listener threw/) });
    });

    it('a throwing scheduler:error listener cannot cause a loop', async () => {
        const { scheduler, clock } = makeScheduler();
        scheduler.on('scheduler:error', () => {
            throw new Error('error listener bug');
        });
        scheduler.on('run:started', () => {
            throw new Error('first bug');
        });
        scheduler.add({ name: 'a', schedule: { every: '1s' }, action: () => 1 });
        await scheduler.start();
        await clock.advance('3s');
        expect(scheduler.get('a')?.runCount).toBe(3);
    });

    it('sends ctx.log() entries to the logger with task and run, including meta for routing', async () => {
        const { scheduler, clock, logs } = makeScheduler();
        scheduler.add({
            name: 'notify',
            schedule: { every: '1s' },
            action: ctx => ctx.log({ level: 'warn', message: 'rate limit hit', meta: { type: 'telegram' } })
        });
        await scheduler.start();
        await clock.advance('1s');
        expect(logs).toContainEqual(
            expect.objectContaining({ level: 'warn', message: 'rate limit hit', task: 'notify', runId: 'run-1', meta: { type: 'telegram' } })
        );
    });

    it('an async logger is awaited by ctx.log(), and a failing logger is reported, not thrown', async () => {
        const delivered: string[] = [];
        const { scheduler, clock, errors } = makeScheduler({
            logger: {
                log: async entry => {
                    if (entry.message === 'explode') throw new Error('sink down');
                    await new Promise(resolve => setImmediate(resolve));
                    delivered.push(entry.message);
                }
            }
        });
        const order: string[] = [];
        scheduler.add({
            name: 'a',
            schedule: { every: '1s' },
            action: async ctx => {
                await ctx.log('first');
                order.push(`after log, delivered=${delivered.includes('first')}`);
                await ctx.log('explode');
                return 'still fine';
            }
        });
        await scheduler.start();
        await clock.advance('1s');
        expect(order).toEqual(['after log, delivered=true']);
        expect((await scheduler.history()).runs[0]?.outcome).toBe('success');
        expect(errors.some(e => /logger failed/.test(e.message))).toBe(true);
    });

    it('logs failures at error level by default', async () => {
        const { scheduler, clock, logs } = makeScheduler();
        scheduler.add({ name: 'a', schedule: { every: '1s' }, action: () => { throw new Error('kaput'); } });
        await scheduler.start();
        await clock.advance('1s');
        expect(logs).toContainEqual(expect.objectContaining({ level: 'error', task: 'a', message: expect.stringMatching(/failure: kaput/) }));
    });

    it('puts the error, with its stack, in the meta of a failure log entry', async () => {
        const { scheduler, clock, logs } = makeScheduler();
        scheduler.add({ name: 'a', schedule: { every: '1s' }, timeout: '5s', action: () => { throw new TypeError('kaput'); } });
        scheduler.add({ name: 'slow', schedule: { every: '1s' }, timeout: '1s', action: ctx => new Promise(r => ctx.signal.addEventListener('abort', r)) });
        await scheduler.start();
        await clock.advance('2s');
        const failure = logs.find(entry => entry.task === 'a' && entry.level === 'error');
        expect(failure?.meta).toEqual({ error: expect.objectContaining({ name: 'TypeError', message: 'kaput', stack: expect.stringContaining('kaput') }) });
        const timeout = logs.find(entry => entry.task === 'slow' && entry.level === 'error');
        expect(timeout?.message).toMatch(/ended with timeout/);
        expect(timeout?.meta).toEqual({ error: expect.objectContaining({ message: expect.any(String) }) });
        expect(logs.filter(entry => entry.level !== 'error').every(entry => entry.meta === undefined)).toBe(true);
    });

    it('logs a reported error with its cause in the text and both errors, with stacks, in meta', async () => {
        const { scheduler, clock, logs, errors } = makeScheduler({
            store: { recordRun: () => Promise.reject(new RangeError('disk full')), listRuns: () => ({ runs: [] }) }
        });
        scheduler.add({ name: 'a', schedule: { every: '1s' }, action: () => 1 });
        scheduler.on('run:started', () => {
            throw 'listener bug';
        });
        await scheduler.start();
        await clock.advance('1s');
        const store = logs.find(entry => /store failed/.test(entry.message));
        expect(store).toMatchObject({ level: 'error', task: 'a', message: 'the store failed to record a run: disk full' });
        expect(store?.meta).toEqual({
            error: expect.objectContaining({ name: 'TaskSchedulerError', code: ErrorCode.INTERNAL, stack: expect.any(String) }),
            cause: expect.objectContaining({ name: 'RangeError', message: 'disk full', stack: expect.stringContaining('disk full') })
        });
        const listener = logs.find(entry => /listener threw/.test(entry.message));
        expect(listener?.message).toBe('a "run:started" event listener threw: listener bug');
        expect(listener?.meta?.['cause']).toEqual({ name: 'string', message: 'listener bug' });
        expect(errors).toHaveLength(2);
    });

    it('a failing store is reported and scheduling continues', async () => {
        const { scheduler, clock, errors } = makeScheduler({
            store: {
                recordRun: () => Promise.reject(new Error('disk full')),
                listRuns: () => ({ runs: [] })
            }
        });
        scheduler.add({ name: 'a', schedule: { every: '1s' }, action: () => 1 });
        await scheduler.start();
        await clock.advance('2s');
        expect(scheduler.get('a')?.runCount).toBe(2);
        expect(errors.filter(e => /store failed/.test(e.message))).toHaveLength(2);
    });
});
