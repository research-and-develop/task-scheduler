import { describe, expect, it } from 'vitest';
import { createScheduler } from '../../src/scheduler/create-scheduler.ts';
import { Slots } from '../../src/scheduler/slots.ts';
import { deferred, makeScheduler } from '../helpers/scheduler.ts';

describe('Slots', () => {
    it('starts up to the limit at once, then hands freed slots out first in, first out', () => {
        const slots = new Slots(2);
        const started: string[] = [];
        const waiter = (name: string) => ({ name, start: () => void started.push(name) });
        ['a', 'b', 'c', 'd'].forEach(name => slots.acquire(waiter(name)));
        expect(started).toEqual(['a', 'b']);
        slots.release();
        expect(started).toEqual(['a', 'b', 'c']);
        slots.release();
        slots.release();
        slots.release();
        slots.acquire(waiter('e'));
        slots.acquire(waiter('f'));
        expect(started).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    });

    it('drops matching waiters without starting them', () => {
        const slots = new Slots<{ name: string; start(): void }>(1);
        const started: string[] = [];
        const waiter = (name: string) => ({ name, start: () => void started.push(name) });
        ['a', 'b', 'c'].forEach(name => slots.acquire(waiter(name)));
        expect(slots.drop(w => w.name === 'b').map(w => w.name)).toEqual(['b']);
        slots.release();
        slots.release();
        expect(started).toEqual(['a', 'c']);
    });
});

describe('maxConcurrent', () => {
    it('runs over the limit wait their turn as `queued`, in the order they came due', async () => {
        const { scheduler, clock } = makeScheduler({ maxConcurrent: 1 });
        const gates = { a: deferred(), b: deferred(), c: deferred() };
        const order: string[] = [];
        for (const name of ['a', 'b', 'c'] as const) {
            scheduler.add({
                name,
                schedule: { hours: 12 },
                action: async () => {
                    order.push(name);
                    await gates[name].promise;
                }
            });
        }
        await scheduler.start();
        const runs = [scheduler.trigger('a'), scheduler.trigger('b'), scheduler.trigger('c')];
        await clock.flush();
        expect(order).toEqual(['a']);
        expect(scheduler.list().map(task => task.status)).toEqual(['running', 'queued', 'queued']);
        gates.a.resolve();
        await clock.flush();
        expect(order).toEqual(['a', 'b']);
        gates.b.resolve();
        gates.c.resolve();
        await clock.flush();
        expect(order).toEqual(['a', 'b', 'c']);
        expect((await Promise.all(runs)).map(run => run?.outcome)).toEqual(['success', 'success', 'success']);
    });

    it('a task waiting for a slot is busy for its overlap rule', async () => {
        const { scheduler, clock } = makeScheduler({ maxConcurrent: 1 });
        const gate = deferred();
        scheduler
            .add({ name: 'hog', schedule: { hours: 12 }, action: () => gate.promise })
            .add({ name: 'job', schedule: { hours: 12 }, action: () => 1 });
        await scheduler.start();
        void scheduler.trigger('hog');
        const first = scheduler.trigger('job');
        expect(await scheduler.trigger('job')).toBeNull(); // skipped: the first is still waiting
        gate.resolve();
        await clock.flush();
        expect(await first).toMatchObject({ outcome: 'success' });
    });

    it('stop() drops runs still waiting for a slot', async () => {
        const { scheduler, clock } = makeScheduler({ maxConcurrent: 1, gracePeriod: '1s' });
        scheduler
            .add({ name: 'hog', schedule: { hours: 12 }, action: () => new Promise(() => {}) })
            .add({ name: 'job', schedule: { hours: 12 }, action: () => 1 });
        await scheduler.start();
        void scheduler.trigger('hog');
        const waiting = scheduler.trigger('job');
        const stopped = scheduler.stop();
        expect(await waiting).toBeNull();
        await clock.advance('1s');
        await stopped;
        expect(await scheduler.history({ task: 'job' })).toEqual([]);
    });

    it.each([0, -1, 1.5, NaN])('rejects maxConcurrent %d', maxConcurrent => {
        expect(() => createScheduler({ maxConcurrent })).toThrow(RangeError);
    });
});

describe('regression: a retry waiting for a slot', () => {
    const setup = async () => {
        const { scheduler, clock } = makeScheduler({ maxConcurrent: 1 });
        const gate = deferred();
        const skipped: unknown[] = [];
        scheduler.on('run:skipped', event => skipped.push(event));
        scheduler
            .add({ name: 'a', schedule: { every: '1h' }, retry: { attempts: 3, delay: '1s' }, action: () => { throw new Error('x'); } })
            .add({ name: 'b', schedule: { every: '1h' }, action: () => gate.promise })
            .add({ name: 'child', after: 'a', action: () => 1 });
        await scheduler.start();
        const result = scheduler.trigger('a');
        await clock.flush();
        void scheduler.trigger('b'); // takes the only slot
        await clock.advance('1500ms'); // a's retry timer fires; the retry waits for the slot
        expect(scheduler.get('a')?.status).toBe('queued');
        return { scheduler, gate, skipped, result };
    };

    it.each(['pause', 'stop'] as const)('ends its sequence with the failed attempt when dropped by %s()', async how => {
        const { scheduler, gate, skipped, result } = await setup();
        if (how === 'pause') scheduler.pause('a');
        else void scheduler.stop();
        const record = await result;
        expect(record?.outcome).toBe('failure');
        expect(record?.attempt).toBe(1);
        expect(skipped).toEqual(how === 'pause' ? [expect.objectContaining({ task: 'child', reason: 'parent-failed' })] : expect.any(Array));
        expect(skipped).not.toContainEqual(expect.objectContaining({ task: 'a' }));
        gate.resolve();
        await scheduler.stop();
    });
});
