import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import type { ActionContext } from '../../src/task/types.ts';
import { createMemoryStateStore, simulateCrash } from '../../src/testing.ts';
import { makePersistent, mirroredStore } from '../helpers/persistence.ts';

const SECOND = 1000;
const hourly = { name: 'x', schedule: { every: '1h' }, action: () => 1 } as const;
/** An action that runs until its run is aborted. */
const untilAborted = (ctx: ActionContext) =>
    new Promise((_, reject) => ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason as Error)));

/** Two schedulers on one store and one clock: the first started, the second not yet. */
async function pair(secondOptions: { claimTimeout?: string } = {}) {
    const { store, saves } = mirroredStore();
    const first = makePersistent({ store });
    await first.scheduler.add(hourly).start();
    const second = makePersistent({ store, clock: first.clock, ...secondOptions });
    second.scheduler.add(hourly);
    return { first, second, clock: first.clock, store, saves };
}

describe('leases: one scheduler per store', () => {
    it('waits while another scheduler holds the store, logging once, and starts when it stops', async () => {
        const { first, second, clock } = await pair();
        const started = second.scheduler.start();
        await clock.advance(25 * SECOND);
        expect(second.scheduler.state).toBe('idle');
        expect(second.messages('info').filter(line => line.startsWith('waiting for the store'))).toEqual([
            expect.stringMatching(/^waiting for the store: the in-memory state store is held by .+:\d+:\w+, renewed 0s ago/)
        ]);
        await first.scheduler.stop();
        await clock.advance(10 * SECOND);
        await started;
        expect(second.scheduler.state).toBe('running');
        await second.scheduler.stop();
    });

    it('gives up after claimTimeout with STORE_LOCKED, stays idle, and can start later', async () => {
        const { first, second, clock } = await pair({ claimTimeout: '25s' });
        const started = second.scheduler.start();
        const failed = expect(started).rejects.toMatchObject({
            code: ErrorCode.STORE_LOCKED,
            message: expect.stringMatching(/^gave up after waiting 25000 ms \(claimTimeout\) for the store: .* is held by/)
        });
        await clock.advance(30 * SECOND);
        await failed;
        expect(second.scheduler.state).toBe('idle');
        await first.scheduler.stop();
        await second.scheduler.start();
        expect(second.scheduler.state).toBe('running');
        await second.scheduler.stop();
    });

    it('shares one promise between start() calls while claiming', async () => {
        const { first, second, clock } = await pair();
        const a = second.scheduler.start();
        expect(second.scheduler.start()).toBe(a);
        await first.scheduler.stop();
        await clock.advance(10 * SECOND);
        await a;
        await second.scheduler.stop();
    });

    it('restores a task added while start() waits for the store', async () => {
        const { first, second, clock } = await pair();
        const started = second.scheduler.start();
        await first.scheduler.trigger('x');
        await first.scheduler.stop();
        second.scheduler.add({ name: 'late', schedule: { every: '1h' }, action: () => 1 });
        await clock.advance(10 * SECOND);
        await started;
        expect(second.scheduler.get('x')?.runCount).toBe(1);
        expect(second.scheduler.list().map(task => task.name)).toEqual(['x', 'late']);
        await second.scheduler.stop();
    });

    it('stop() while claiming stops waiting at once: start() rejects, nothing is saved or released', async () => {
        const { first, second, clock, saves } = await pair();
        const started = second.scheduler.start();
        const failed = expect(started).rejects.toMatchObject({
            code: ErrorCode.INVALID_STATE,
            message: 'stop() was called while start() was claiming the store'
        });
        await clock.advance(SECOND);
        const before = saves();
        await second.scheduler.stop();
        await failed;
        expect(second.scheduler.state).toBe('stopped');
        expect(saves()).toBe(before);
        await clock.advance(60 * SECOND);
        expect(first.errors).toEqual([]);
        expect(first.scheduler.state).toBe('running');
        await first.scheduler.stop();
    });

    it('takes over after a crash once the lease expires, with the state saved before it', async () => {
        const { first, second, clock } = await pair();
        await first.scheduler.trigger('x');
        await clock.flush();
        await simulateCrash(first.scheduler);
        expect(first.scheduler.state).toBe('stopped');
        const started = second.scheduler.start();
        await clock.advance(20 * SECOND);
        expect(second.scheduler.state).toBe('idle');
        await clock.advance(20 * SECOND);
        await started;
        expect(second.scheduler.get('x')?.runCount).toBe(1);
        await second.scheduler.stop();
    });

    it('keeps renewing through the grace period, so nobody takes over while tasks still run', async () => {
        const { store } = mirroredStore();
        const first = makePersistent({ store, gracePeriod: '1m' });
        let finish!: () => void;
        first.scheduler.add({ name: 'slow', schedule: { every: '1h' }, action: () => new Promise<void>(r => (finish = r)) });
        await first.scheduler.start();
        void first.scheduler.trigger('slow');
        await first.clock.flush();
        const stopped = first.scheduler.stop();
        const second = makePersistent({ store, clock: first.clock });
        const started = second.scheduler.add({ name: 'slow', schedule: { every: '1h' }, action: () => 1 }).start();
        await first.clock.advance(45 * SECOND);
        expect(second.scheduler.state).toBe('idle');
        finish();
        await stopped;
        await first.clock.advance(10 * SECOND);
        await started;
        expect(second.scheduler.get('slow')?.runCount).toBe(1);
        await second.scheduler.stop();
    });
});

describe('leases: fencing', () => {
    it('stops at once when another scheduler took the store: running tasks are cancelled, nothing more is saved', async () => {
        const { store, saves } = mirroredStore();
        const run = makePersistent({ store, gracePeriod: '1h' });
        await run.scheduler.add({ name: 'long', schedule: { every: '1h' }, action: untilAborted }).start();
        const record = run.scheduler.trigger('long');
        await run.clock.flush();
        store.claim({ owner: 'intruder', now: run.clock.now() + 60 * SECOND, expiresAfterMs: 30 * SECOND });
        const before = saves();
        await run.clock.advance(10 * SECOND);
        await run.clock.flush();
        expect(run.errors.map(error => [(error as { code?: string }).code, error.message])).toEqual([
            [ErrorCode.STORE_LOCKED, 'lost the store at the in-memory state store; stopping']
        ]);
        expect(await record).toMatchObject({ outcome: 'cancelled' });
        expect(run.scheduler.state).toBe('stopped');
        expect(saves()).toBe(before);
    });

    it('fences itself when no renewal succeeded for 20 s and one more try failed, reporting the failure once', async () => {
        const inner = createMemoryStateStore();
        let broken = false;
        const store = {
            ...inner,
            renew: (request: Parameters<typeof inner.renew>[0]) => {
                if (broken) throw new Error('disk gone');
                return inner.renew(request);
            }
        };
        const run = makePersistent({ store });
        await run.scheduler.add(hourly).start();
        broken = true;
        await run.clock.advance(10 * SECOND);
        expect(run.errors.map(error => error.message)).toEqual(['the store failed to renew the lease; trying again']);
        expect(run.scheduler.state).toBe('running');
        await run.clock.advance(10 * SECOND);
        expect(run.scheduler.state).toBe('running');
        await run.clock.advance(SECOND);
        expect(run.errors.map(error => error.message)).toEqual([
            'the store failed to renew the lease; trying again',
            'lost the store at the in-memory state store; stopping'
        ]);
        expect(run.errors[1]?.cause).toMatchObject({ message: 'no lease renewal succeeded for 21s', cause: { message: 'disk gone' } });
        expect(run.scheduler.state).toBe('stopped');
    });

    it('fences itself when a save finds the store taken', async () => {
        const { store } = mirroredStore();
        const run = makePersistent({ store });
        await run.scheduler.add(hourly).start();
        store.claim({ owner: 'intruder', now: run.clock.now() + 60 * SECOND, expiresAfterMs: 30 * SECOND });
        await run.scheduler.trigger('x');
        await run.clock.flush();
        expect(run.errors).toEqual([expect.objectContaining({ code: ErrorCode.STORE_LOCKED })]);
        expect(run.scheduler.state).toBe('stopped');
    });
});

describe('leases: a store that refuses a run record', () => {
    /** A store whose `recordRun` fails with `code` once `broken`. */
    async function refusing(code: string, how: 'throws' | 'rejects') {
        const { store, saves } = mirroredStore();
        let broken = false;
        const recordRun: typeof store.recordRun = record => {
            if (!broken) return store.recordRun(record);
            const error = Object.assign(new Error('refused'), { code });
            if (how === 'throws') throw error;
            return Promise.reject(error);
        };
        const run = makePersistent({ store: { ...store, recordRun } });
        await run.scheduler.add(hourly).add({ ...hourly, name: 'y' }).start();
        return { ...run, saves, breakIt: () => void (broken = true) };
    }

    it.each(['throws', 'rejects'] as const)('fences once, without reporting each record, when it %s STORE_LOCKED', async how => {
        const { scheduler, errors, clock, breakIt } = await refusing(ErrorCode.STORE_LOCKED, how);
        breakIt();
        const records = await Promise.all([scheduler.trigger('x'), scheduler.trigger('y')]);
        expect(records.map(record => record?.outcome)).toEqual(['success', 'success']);
        await clock.flush();
        expect(errors).toEqual([
            expect.objectContaining({
                code: ErrorCode.STORE_LOCKED,
                message: 'lost the store at the in-memory state store; stopping',
                cause: expect.objectContaining({ message: 'refused' })
            })
        ]);
        expect(scheduler.state).toBe('stopped');
    });

    it('reports any other error and keeps running', async () => {
        const { scheduler, errors, clock, breakIt } = await refusing(ErrorCode.INTERNAL, 'throws');
        breakIt();
        await scheduler.trigger('x');
        await clock.flush();
        expect(errors.map(error => error.message)).toEqual(['the store failed to record a run']);
        expect(scheduler.state).toBe('running');
        await scheduler.stop();
    });
});

describe('leases: a store that cannot be claimed', () => {
    it('rejects start() with the store error at once, and stays idle', async () => {
        const inner = createMemoryStateStore();
        const unreadable = Object.assign(new Error('state.json: not JSON'), { code: ErrorCode.STORE_INVALID });
        const store = {
            ...inner,
            claim: () => {
                throw unreadable;
            }
        };
        const run = makePersistent({ store });
        await expect(run.scheduler.add(hourly).start()).rejects.toBe(unreadable);
        expect(run.scheduler.state).toBe('idle');
        await run.scheduler.stop();
        expect(run.errors).toEqual([]);
    });
});
