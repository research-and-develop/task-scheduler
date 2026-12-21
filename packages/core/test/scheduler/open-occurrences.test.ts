import { describe, expect, it } from 'vitest';
import { createMemoryStateStore, simulateCrash } from '../../src/testing.ts';
import type { TaskDefinition } from '../../src/task/types.ts';
import { local } from '../helpers/local.ts';
import { makePersistent, mirroredStore } from '../helpers/persistence.ts';
import { deferred } from '../helpers/scheduler.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const T0 = local(2023, 11, 20, 10);

/** Actions that wait for the test, one gate per call. */
function gates() {
    const all: ReturnType<typeof deferred<unknown>>[] = [];
    return {
        all,
        action: () => {
            const gate = deferred<unknown>();
            all.push(gate);
            return gate.promise;
        }
    };
}

/** A persistent scheduler with one every-minute task "x" (first due at 10:01), and its saved state. */
async function setup(extra: Partial<TaskDefinition> = {}, options: { maxConcurrent?: number } = {}) {
    const { store, saved } = mirroredStore();
    const run = makePersistent({ store, ...options });
    const x = gates();
    run.scheduler.add({ name: 'x', schedule: { minutes: '*' }, action: x.action, ...extra } as TaskDefinition);
    await run.scheduler.start();
    const state = async () => {
        await run.clock.flush();
        return saved.get('x') ?? {};
    };
    return { ...run, store, saved, x, state };
}

describe('open occurrences', () => {
    it('opens when the timer fires and closes when the run ends', async () => {
        const { scheduler, clock, x, state } = await setup();
        await clock.advance(MINUTE);
        expect((await state()).openSince).toBe(T0 + MINUTE);
        x.all[0]?.resolve(1);
        expect((await state()).openSince).toBeUndefined();
        await scheduler.stop();
    });

    it('closes an occurrence skipped by overlap, keeping the one still running', async () => {
        const { scheduler, clock, x, state } = await setup();
        await clock.advance(2 * MINUTE);
        expect(x.all).toHaveLength(1);
        expect((await state()).openSince).toBe(T0 + MINUTE);
        x.all[0]?.resolve(1);
        expect((await state()).openSince).toBeUndefined();
        await scheduler.stop();
    });

    it('keeps the earliest of several open occurrences (overlap: queue)', async () => {
        const { scheduler, clock, x, state } = await setup({ overlap: 'queue' });
        await clock.advance(2 * MINUTE);
        expect((await state()).openSince).toBe(T0 + MINUTE);
        x.all[0]?.resolve(1);
        expect((await state()).openSince).toBe(T0 + 2 * MINUTE);
        x.all[1]?.resolve(1);
        expect((await state()).openSince).toBeUndefined();
        await scheduler.stop();
    });

    it('a retry keeps its occurrence open until the sequence ends', async () => {
        let calls = 0;
        const { scheduler, clock, state } = await setup({
            schedule: { hours: '*' },
            retry: { attempts: 2, delay: '30s' },
            action: () => (++calls === 1 ? new Error('flaky') : 1)
        });
        await clock.advance(60 * MINUTE);
        expect(calls).toBe(1);
        expect((await state()).openSince).toBe(T0 + 60 * MINUTE);
        await clock.advance(30 * SECOND);
        expect(calls).toBe(2);
        expect((await state()).openSince).toBeUndefined();
        await scheduler.stop();
    });

    it("doesn't track startup or manual runs", async () => {
        const { scheduler, clock, x, state } = await setup({ runOnStart: true, overlap: 'allow' });
        void scheduler.trigger('x');
        await clock.flush();
        expect(x.all).toHaveLength(2);
        expect((await state()).openSince).toBeUndefined();
        for (const gate of x.all) gate.resolve(1);
        await scheduler.stop();
    });

    it('closes occurrences abandoned while running: a pause with a retry waiting, an update of the trigger', async () => {
        const failing = await setup({ retry: { attempts: 3, delay: '30s' }, action: () => new Error('down') });
        await failing.clock.advance(MINUTE);
        expect((await failing.state()).openSince).toBe(T0 + MINUTE);
        failing.scheduler.pause('x');
        expect((await failing.state()).openSince).toBeUndefined();
        await failing.scheduler.stop();

        const queued = await setup({ overlap: 'queue' });
        await queued.clock.advance(2 * MINUTE);
        queued.x.all[0]?.resolve(1);
        await queued.clock.flush();
        queued.scheduler.update('x', { schedule: { hours: '*' } });
        queued.x.all[1]?.resolve(1);
        expect((await queued.state()).openSince).toBeUndefined();
        await queued.scheduler.stop();
    });

    it('resume() forgets what the pause cut short', async () => {
        const { scheduler, clock, x, state } = await setup();
        await clock.advance(MINUTE);
        scheduler.pause('x');
        expect((await state()).openSince).toBe(T0 + MINUTE);
        await clock.advance(5 * MINUTE);
        scheduler.resume('x');
        expect(await state()).toMatchObject({ coveredUntil: T0 + 6 * MINUTE });
        expect((await state()).openSince).toBeUndefined();
        x.all[0]?.resolve(1);
        expect((await state()).openSince).toBeUndefined();
        await scheduler.stop();
    });
});

describe('open occurrences when the scheduler stops', () => {
    it('keeps a run cancelled at the end of the grace period', async () => {
        const { scheduler, clock, state } = await setup();
        await clock.advance(MINUTE);
        const stopping = scheduler.stop({ gracePeriod: '1s' });
        await clock.advance(SECOND);
        await stopping;
        expect((await state()).openSince).toBe(T0 + MINUTE);
    });

    it('closes a run that succeeds during the grace period, and keeps one that fails', async () => {
        const ok = await setup();
        await ok.clock.advance(MINUTE);
        const stoppingOk = ok.scheduler.stop({ gracePeriod: '1m' });
        ok.x.all[0]?.resolve(1);
        await stoppingOk;
        expect((await ok.state()).openSince).toBeUndefined();

        const bad = await setup({ retry: { attempts: 3, delay: '1s' } });
        await bad.clock.advance(MINUTE);
        const stoppingBad = bad.scheduler.stop({ gracePeriod: '1m' });
        bad.x.all[0]?.reject(new Error('boom'));
        await stoppingBad;
        expect((await bad.state()).openSince).toBe(T0 + MINUTE);
    });

    it('keeps a retry waiting and a run waiting for a slot', async () => {
        const retrying = await setup({ retry: { attempts: 3, delay: '30s' }, action: () => new Error('down') });
        await retrying.clock.advance(MINUTE);
        await retrying.scheduler.stop();
        expect((await retrying.state()).openSince).toBe(T0 + MINUTE);

        const slots = await setup({}, { maxConcurrent: 1 });
        const busy = gates();
        slots.scheduler.add({ name: 'busy', schedule: { seconds: 30 }, action: busy.action });
        await slots.clock.advance(MINUTE);
        expect(slots.scheduler.get('x')?.status).toBe('queued');
        const stopping = slots.scheduler.stop();
        busy.all[0]?.resolve(1);
        await stopping;
        expect((await slots.state()).openSince).toBe(T0 + MINUTE);
    });

    it('a crash leaves what was saved last', async () => {
        const { scheduler, clock, saved } = await setup();
        await clock.advance(MINUTE);
        await clock.flush();
        await simulateCrash(scheduler);
        await clock.flush();
        expect(saved.get('x')?.openSince).toBe(T0 + MINUTE);
    });
});

describe('covered until', () => {
    it('starts at the first start, follows each occurrence, and stands still while paused', async () => {
        const { scheduler, clock, x, state } = await setup({ overlap: 'allow' });
        expect((await state()).coveredUntil).toBe(T0);
        await clock.advance(MINUTE);
        expect((await state()).coveredUntil).toBe(T0 + MINUTE);
        scheduler.pause('x');
        await clock.advance(10 * MINUTE);
        expect((await state()).coveredUntil).toBe(T0 + MINUTE);
        for (const gate of x.all) gate.resolve(1);
        await scheduler.stop();
    });

    it('moves to now on an update of the trigger or bounds, or one that re-enables the task', async () => {
        const { scheduler, clock, state } = await setup({ schedule: { hours: '*' }, overlap: 'allow', action: () => 1 });
        await clock.advance(5 * MINUTE);
        scheduler.update('x', { schedule: { hours: '*', times: 5 } });
        expect((await state()).coveredUntil).toBe(T0 + 5 * MINUTE);
        await clock.advance(5 * MINUTE);
        scheduler.update('x', { schedule: { minutes: '*/30' } });
        expect((await state()).coveredUntil).toBe(T0 + 10 * MINUTE);
        await clock.advance(5 * MINUTE);
        scheduler.update('x', { args: 1 });
        expect((await state()).coveredUntil).toBe(T0 + 10 * MINUTE);

        for (let i = 0; i < 1001; i++) void scheduler.trigger('x');
        await clock.flush();
        expect(scheduler.get('x')?.status).toBe('disabled');
        await clock.advance(5 * MINUTE);
        scheduler.update('x', { args: 2 });
        expect((await state()).coveredUntil).toBe(T0 + 20 * MINUTE);
        await scheduler.stop();
    });

    it('moves to now at a restart that changed the bounds or the trigger', async () => {
        const store = mirroredStore(createMemoryStateStore());
        const first = makePersistent({ store: store.store });
        first.scheduler.add({ name: 'a', schedule: { hours: '*' }, action: () => 1 });
        first.scheduler.add({ name: 'b', schedule: { hours: '*' }, action: () => 1 });
        first.scheduler.add({ name: 'c', schedule: { hours: '*' }, action: () => 1 });
        await first.scheduler.start();
        await first.clock.advance(60 * MINUTE);
        await first.scheduler.stop();
        await first.clock.advance(30 * MINUTE);

        const second = makePersistent({ store: store.store, clock: first.clock });
        second.scheduler.add({ name: 'a', schedule: { hours: '*', times: 9 }, action: () => 1 });
        second.scheduler.add({ name: 'b', schedule: { hours: '*/2' }, action: () => 1 });
        second.scheduler.add({ name: 'c', schedule: { hours: '*' }, action: () => 1 });
        await second.scheduler.start();
        await second.clock.flush();
        expect(store.saved.get('a')).toMatchObject({ coveredUntil: T0 + 90 * MINUTE, occurrences: 1 });
        expect(store.saved.get('b')).toMatchObject({ coveredUntil: T0 + 90 * MINUTE, occurrences: 0 });
        expect(store.saved.get('c')).toMatchObject({ coveredUntil: T0 + 60 * MINUTE, occurrences: 1 });
        await second.scheduler.stop();
    });
});
