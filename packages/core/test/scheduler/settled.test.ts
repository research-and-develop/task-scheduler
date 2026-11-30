import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { RUNAWAY_STARTS_PER_SECOND } from '../../src/scheduler/run-guards.ts';
import { deferred, makeScheduler } from '../helpers/scheduler.ts';

const fail = () => {
    throw new Error('x');
};

/** Whether a promise has settled after letting microtasks run. */
async function isDone(promise: Promise<unknown>, flush: () => Promise<void>): Promise<boolean> {
    let done = false;
    void promise.then(
        () => (done = true),
        () => (done = true)
    );
    await flush();
    return done;
}

describe('settled()', () => {
    it('resolves at once before start, when nothing is pending, and after stop', async () => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'job', schedule: { every: '1h' }, action: () => 1 });
        await scheduler.settled();
        await scheduler.start();
        await scheduler.settled(); // a future schedule timer doesn't count
        await scheduler.stop();
        await scheduler.settled();
    });

    it('waits for an attempt in progress (the end of an attempt re-checks)', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        scheduler.add({ name: 'job', schedule: { every: '1h' }, action: () => gate.promise });
        await scheduler.start();
        void scheduler.trigger('job');
        const settled = scheduler.settled();
        expect(await isDone(settled, clock.flush)).toBe(false);
        gate.resolve();
        expect(await isDone(settled, clock.flush)).toBe(true);
    });

    it('waits for retries and for the children a finishing run triggers', async () => {
        const { scheduler, clock } = makeScheduler();
        const order: string[] = [];
        let attempts = 0;
        scheduler
            .add({ name: 'parent', schedule: { every: '1d' }, retry: { attempts: 2, delay: '1m' }, action: () => (++attempts === 1 ? fail() : 'ok') })
            .add({ name: 'child', after: 'parent', action: () => void order.push('child') });
        await scheduler.start();
        void scheduler.trigger('parent');
        const settled = scheduler.settled().then(() => order.push('settled'));
        expect(await isDone(settled, clock.flush)).toBe(false);
        await clock.advance('1m');
        await settled;
        expect(order).toEqual(['child', 'settled']);
    });

    it('waits for queued runs (overlap: queue)', async () => {
        const { scheduler, clock } = makeScheduler();
        const gates = [deferred(), deferred()];
        let n = 0;
        scheduler.add({ name: 'job', schedule: { every: '1d' }, overlap: 'queue', action: () => gates[n++]?.promise });
        await scheduler.start();
        void scheduler.trigger('job');
        void scheduler.trigger('job');
        const settled = scheduler.settled();
        gates[0]?.resolve();
        expect(await isDone(settled, clock.flush)).toBe(false);
        gates[1]?.resolve();
        expect(await isDone(settled, clock.flush)).toBe(true);
    });

    it('re-checks when pause() drops a pending retry', async () => {
        const { scheduler, clock } = makeScheduler();
        scheduler.add({ name: 'job', schedule: { every: '1d' }, retry: { attempts: 3, delay: '1h' }, action: fail });
        await scheduler.start();
        void scheduler.trigger('job');
        await clock.flush();
        const settled = scheduler.settled();
        expect(await isDone(settled, clock.flush)).toBe(false);
        scheduler.pause('job');
        expect(await isDone(settled, clock.flush)).toBe(true);
    });

    it('re-checks when a run waiting for a slot is dropped', async () => {
        const { scheduler, clock } = makeScheduler({ maxConcurrent: 1 });
        const gate = deferred();
        scheduler
            .add({ name: 'slow', schedule: { every: '1d' }, action: () => gate.promise })
            .add({ name: 'waiting', schedule: { every: '1d' }, action: () => 1 });
        await scheduler.start();
        void scheduler.trigger('slow');
        void scheduler.trigger('waiting');
        await clock.flush();
        const settled = scheduler.settled();
        scheduler.pause('waiting');
        expect(await isDone(settled, clock.flush)).toBe(false); // slow still runs
        gate.resolve();
        expect(await isDone(settled, clock.flush)).toBe(true);
    });

    it('waits for the last attempt of a removed task, and re-checks on remove()', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        scheduler
            .add({ name: 'busy', schedule: { every: '1d' }, action: () => gate.promise })
            .add({ name: 'retrying', schedule: { every: '1d' }, retry: { attempts: 2, delay: '1h' }, action: fail });
        await scheduler.start();
        void scheduler.trigger('busy');
        void scheduler.trigger('retrying');
        await clock.flush();
        const settled = scheduler.settled();
        scheduler.remove('busy');
        scheduler.remove('retrying');
        expect(await isDone(settled, clock.flush)).toBe(false);
        gate.resolve();
        expect(await isDone(settled, clock.flush)).toBe(true);
    });

    it('re-checks when the runaway guard drops a run before it starts', async () => {
        const { scheduler, clock } = makeScheduler();
        scheduler.add({ name: 'loop', schedule: { every: '1h' }, overlap: 'allow', retry: { attempts: 2, delay: 0 }, action: fail });
        await scheduler.start();
        for (let i = 0; i < RUNAWAY_STARTS_PER_SECOND; i++) void scheduler.trigger('loop');
        const settled = scheduler.settled();
        await clock.flush();
        await settled;
        expect(scheduler.get('loop')?.status).toBe('disabled');
    });

    it('a skipped run changes nothing pending: settled still waits for the run in progress', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        scheduler.add({ name: 'job', schedule: { every: '1d' }, action: () => gate.promise });
        await scheduler.start();
        void scheduler.trigger('job');
        const skipped = scheduler.trigger('job'); // overlap: skip
        const settled = scheduler.settled();
        expect(await skipped).toBeNull();
        expect(await isDone(settled, clock.flush)).toBe(false);
        gate.resolve();
        expect(await isDone(settled, clock.flush)).toBe(true);
    });

    it('{ signal } gives up: rejects with the reason, also when already aborted', async () => {
        const { scheduler, clock } = makeScheduler();
        scheduler.add({ name: 'hang', schedule: { every: '1d' }, action: () => new Promise(() => {}) });
        await scheduler.start();
        void scheduler.trigger('hang');
        await clock.flush();
        const controller = new AbortController();
        const settled = scheduler.settled({ signal: controller.signal });
        controller.abort(new Error('took too long'));
        await expect(settled).rejects.toThrow('took too long');
        await expect(scheduler.settled({ signal: AbortSignal.abort('nope') })).rejects.toBe('nope');
    });

    it('while stopping, resolves when stop() completes', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        const order: string[] = [];
        scheduler.add({ name: 'job', schedule: { every: '1d' }, action: () => gate.promise });
        await scheduler.start();
        void scheduler.trigger('job');
        await clock.flush();
        const waiting = scheduler.settled().then(() => order.push('settled (before stop)'));
        const stopping = scheduler.stop().then(() => order.push('stopped'));
        const during = scheduler.settled().then(() => order.push('settled (while stopping)'));
        expect(await isDone(waiting, clock.flush)).toBe(false);
        gate.resolve();
        await Promise.all([waiting, stopping, during]);
        // Waiters from before the stop are released as it completes; one asked while stopping waits for stop().
        expect(order).toEqual(['settled (before stop)', 'stopped', 'settled (while stopping)']);
    });

    it.each<[unknown, RegExp]>([
        ['soon', /must be an object like \{ signal \}/],
        [{ timeout: 5 }, /unknown settled\(\) option "timeout"/],
        [{ signal: 'abort' }, /"signal" must be an AbortSignal/]
    ])('rejects options %j with INVALID_ARGUMENT', async (options, message) => {
        const { scheduler } = makeScheduler();
        await expect(scheduler.settled(options as never)).rejects.toThrow(message);
        await expect(scheduler.settled(options as never)).rejects.toMatchObject({ code: ErrorCode.INVALID_ARGUMENT });
    });
});
