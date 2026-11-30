import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { deferred, makeScheduler } from '../helpers/scheduler.ts';

const action = () => 'ok';

describe('scheduler lifecycle', () => {
    it('nothing runs before start()', async () => {
        const { scheduler, clock } = makeScheduler();
        const run = vi.fn();
        scheduler.add({ name: 'a', schedule: { every: '1s' }, runOnStart: true, action: run });
        await clock.advance('10s');
        expect(run).not.toHaveBeenCalled();
        expect(scheduler.state).toBe('idle');
    });

    it('add() is chainable and get()/list() return snapshots', async () => {
        const { scheduler } = makeScheduler();
        const returned = scheduler
            .add({ name: 'a', schedule: { every: '1m' }, group: 'g', action })
            .add({ name: 'b', after: 'a', action });
        expect(returned).toBe(scheduler);
        expect(scheduler.list().map(t => t.name)).toEqual(['a', 'b']);
        expect(scheduler.get('a')).toMatchObject({ name: 'a', group: 'g', status: 'idle', runCount: 0 });
        expect(scheduler.get('missing')).toBeUndefined();
        await scheduler.start();
        expect(scheduler.get('a')?.nextRunAt).toBeInstanceOf(Date);
        expect(Object.isFrozen(scheduler.get('a'))).toBe(true);
    });

    it('add() throws on invalid tasks and duplicate names', () => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'a', schedule: { every: '1m' }, action });
        expect(() => scheduler.add({ name: 'a', schedule: { every: '1m' }, action })).toThrow(
            expect.objectContaining({ code: ErrorCode.DUPLICATE_TASK })
        );
        expect(() => scheduler.add({ name: 'b', schedule: { hours: 'x' }, action })).toThrow(/schedule\.hours/);
        expect(scheduler.list()).toHaveLength(1);
    });

    it('start() validates the whole graph, in any order of add()', async () => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'child', after: 'parent', action }).add({ name: 'parent', schedule: { every: '1m' }, action });
        await expect(scheduler.start()).resolves.toBeUndefined();

        const broken = makeScheduler().scheduler.add({ name: 'orphan', after: 'nobody', action });
        await expect(broken.start()).rejects.toMatchObject({ code: ErrorCode.UNKNOWN_PARENT });
        expect(broken.state).toBe('idle');

        const loop = makeScheduler()
            .scheduler.add({ name: 'a', after: 'b', action })
            .add({ name: 'b', after: 'a', action });
        await expect(loop.start()).rejects.toMatchObject({ code: ErrorCode.DEPENDENCY_CYCLE });
    });

    it('start() twice and start() after stop() are refused', async () => {
        const { scheduler } = makeScheduler();
        await scheduler.start();
        await expect(scheduler.start()).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
        await scheduler.stop();
        await expect(scheduler.start()).rejects.toThrow(/create a new one/);
    });

    it('a task added while running is planned at once, and validated against the graph', async () => {
        const { scheduler, clock } = makeScheduler();
        await scheduler.start();
        const run = vi.fn();
        scheduler.add({ name: 'late', schedule: { every: '1s' }, action: run });
        await clock.advance('1s');
        expect(run).toHaveBeenCalledTimes(1);

        const startup = vi.fn();
        scheduler.add({ name: 'late-startup', schedule: { hours: 3 }, runOnStart: true, action: startup });
        await clock.flush();
        expect(startup).toHaveBeenCalledTimes(1);

        expect(() => scheduler.add({ name: 'orphan', after: 'nobody', action })).toThrow(
            expect.objectContaining({ code: ErrorCode.UNKNOWN_PARENT })
        );
        expect(scheduler.get('orphan')).toBeUndefined();
    });

    it('stop() stops planning, waits for running tasks, and resolves', async () => {
        const { scheduler, clock } = makeScheduler();
        const release = deferred();
        const run = vi.fn(() => release.promise);
        scheduler.add({ name: 'slow', schedule: { every: '1s' }, action: run });
        await scheduler.start();
        await clock.advance('1s');
        expect(scheduler.get('slow')?.status).toBe('running');

        const stopped = scheduler.stop();
        expect(scheduler.state).toBe('stopping');
        release.resolve();
        await stopped;
        expect(scheduler.state).toBe('stopped');
        expect((await scheduler.history()).runs[0]?.outcome).toBe('success');

        await clock.advance('1m');
        expect(run).toHaveBeenCalledTimes(1);
        expect(clock.pendingTimers()).toBe(0);
    });

    it('stop() cancels runs still going after the grace period', async () => {
        const { scheduler, clock } = makeScheduler({ gracePeriod: '5s' });
        let signal: AbortSignal | undefined;
        scheduler.add({
            name: 'stuck',
            schedule: { every: '1s' },
            action: ctx => {
                signal = ctx.signal;
                return new Promise(() => {});
            }
        });
        await scheduler.start();
        await clock.advance('1s');
        const stopped = scheduler.stop();
        await clock.advance('4s');
        expect(scheduler.state).toBe('stopping');
        await clock.advance('1s');
        await stopped;
        expect(signal?.aborted).toBe(true);
        expect((await scheduler.history()).runs[0]?.outcome).toBe('cancelled');
    });

    it('stop() takes its own grace period, is idempotent, and works before start', async () => {
        const { scheduler, clock } = makeScheduler();
        scheduler.add({ name: 'stuck', schedule: { every: '1s' }, action: () => new Promise(() => {}) });
        await scheduler.start();
        await clock.advance('1s');
        const first = scheduler.stop({ gracePeriod: 0 });
        const second = scheduler.stop();
        await clock.flush();
        await Promise.all([first, second]);
        expect(scheduler.state).toBe('stopped');

        const never = makeScheduler().scheduler;
        await never.stop();
        expect(never.state).toBe('stopped');
        expect(() => never.add({ name: 'a', schedule: { every: 1 }, action })).toThrow(/stopped scheduler/);
    });

    it('supports `await using`', async () => {
        const { scheduler } = makeScheduler();
        await scheduler.start();
        await scheduler[Symbol.asyncDispose]();
        expect(scheduler.state).toBe('stopped');
    });

    it('rejects historyLimit together with a custom store', () => {
        expect(() => makeScheduler({ historyLimit: 5, store: { recordRun() {}, listRuns: () => ({ runs: [] }) } })).toThrow(/historyLimit/);
    });
});
