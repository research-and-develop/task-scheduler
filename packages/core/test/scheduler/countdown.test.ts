import { describe, expect, it } from 'vitest';
import type { StateStore } from '../../src/store/store.ts';
import { createFakeClock, createMemoryStateStore, simulateCrash, type FakeClock } from '../../src/testing.ts';
import type { TaskDefinition } from '../../src/task/types.ts';
import { local } from '../helpers/local.ts';
import { startPersistent } from '../helpers/persistence.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = local(2023, 11, 20, 10);
const iso = (ms: number) => new Date(ms).toISOString();
const every = (period: string, extra: Partial<TaskDefinition> = {}) =>
    ({ name: 'x', schedule: { every: period }, action: () => 1, ...extra }) as TaskDefinition;

/** Starts `task` on the store, runs it for `runFor`, and stops. */
async function session(store: StateStore, clock: FakeClock, task: TaskDefinition, runFor: number) {
    const run = await startPersistent({ store, clock }, [task]);
    await clock.advance(runFor);
    await run.scheduler.stop();
    return run;
}

const nextRun = (run: { scheduler: { get(name: string): { nextRunAt?: Date } | undefined } }) =>
    run.scheduler.get('x')?.nextRunAt?.getTime();

describe('an every schedule keeps its countdown across restarts', () => {
    it('continues where it was when the countdown has time left', async () => {
        const store = createMemoryStateStore();
        const clock = createFakeClock(T0);
        await session(store, clock, every('1h'), 80 * MINUTE);
        await clock.advance(20 * MINUTE);
        const run = await startPersistent({ store, clock }, [every('1h')]);
        expect(run.started).toEqual([]);
        expect(nextRun(run)).toBe(T0 + 2 * HOUR);
        expect(run.messages().filter(line => line.startsWith('missed runs'))).toEqual([]);
        await run.scheduler.stop();
    });

    it('starts from now on the first start, or when the code changed its period', async () => {
        const store = createMemoryStateStore();
        const clock = createFakeClock(T0);
        const first = await startPersistent({ store, clock }, [every('1h')]);
        expect(nextRun(first)).toBe(T0 + HOUR);
        await clock.advance(80 * MINUTE);
        await first.scheduler.stop();
        await clock.advance(20 * MINUTE);
        const run = await startPersistent({ store, clock }, [every('2h')]);
        expect(nextRun(run)).toBe(T0 + 100 * MINUTE + 2 * HOUR);
        await run.scheduler.stop();
    });

    it('counts from a resume after the last run', async () => {
        const store = createMemoryStateStore();
        const clock = createFakeClock(T0);
        const first = await startPersistent({ store, clock }, [every('1h')]);
        await clock.advance(70 * MINUTE);
        first.scheduler.pause('x');
        await clock.advance(20 * MINUTE);
        first.scheduler.resume('x');
        await clock.advance(10 * MINUTE);
        await first.scheduler.stop();
        await clock.advance(20 * MINUTE);
        const run = await startPersistent({ store, clock }, [every('1h')]);
        expect(nextRun(run)).toBe(T0 + 90 * MINUTE + HOUR);
        await run.scheduler.stop();
    });

    it("with 'skip', reports a countdown that ran out as info and counts from now", async () => {
        const store = createMemoryStateStore();
        const clock = createFakeClock(T0);
        await session(store, clock, every('1h'), 80 * MINUTE);
        await clock.advance(70 * MINUTE);
        const run = await startPersistent({ store, clock }, [every('1h')]);
        expect(run.started).toEqual([]);
        expect(run.skipped).toEqual([{ task: 'x', reason: 'missed', trigger: 'schedule' }]);
        expect(run.messages('warn')).toEqual([]);
        expect(run.messages('info')).toContain(`missed runs: x since ${iso(T0 + 2 * HOUR)} (skipped)`);
        expect(nextRun(run)).toBe(T0 + 150 * MINUTE + HOUR);
        await run.scheduler.stop();
    });

    it("with 'once', makes it up at once and counts from the end of that run", async () => {
        const store = createMemoryStateStore();
        const clock = createFakeClock(T0);
        const task = every('1h', { catchUp: 'once' });
        await session(store, clock, task, 80 * MINUTE);
        await clock.advance(70 * MINUTE);
        const run = await startPersistent({ store, clock }, [task]);
        await clock.flush();
        expect(run.started).toEqual([expect.objectContaining({ trigger: 'catch-up', scheduledFor: iso(T0 + 2 * HOUR) })]);
        expect(nextRun(run)).toBe(T0 + 150 * MINUTE + HOUR);
        await run.scheduler.stop();
    });

    it('owes a run a crash cut short even with time left on the countdown', async () => {
        const store = createMemoryStateStore();
        const clock = createFakeClock(T0);
        let calls = 0;
        const task = every('1h', { catchUp: 'once', action: () => (++calls === 1 ? new Promise(() => {}) : 1) });
        const first = await startPersistent({ store, clock }, [task]);
        await clock.advance(HOUR);
        await clock.flush();
        await simulateCrash(first.scheduler);
        await clock.advance(MINUTE);
        const run = await startPersistent({ store, clock }, [task]);
        await clock.flush();
        expect(run.started).toEqual([expect.objectContaining({ trigger: 'catch-up', scheduledFor: iso(T0 + HOUR) })]);
        expect(nextRun(run)).toBe(T0 + HOUR + MINUTE + HOUR);
        await run.scheduler.stop();
    });

    it('uses now for a last run that finished later than now', async () => {
        const store = createMemoryStateStore();
        await session(store, createFakeClock(T0), every('1h'), 80 * MINUTE);
        const run = await startPersistent({ store, clock: createFakeClock(T0 - 24 * HOUR) }, [every('1h')]);
        expect(nextRun(run)).toBe(T0 - 23 * HOUR);
        await run.scheduler.stop();
    });

    it('a startup run resets the countdown, as before', async () => {
        const store = createMemoryStateStore();
        const clock = createFakeClock(T0);
        const task = every('1h', { runOnStart: true });
        await session(store, clock, task, 80 * MINUTE);
        await clock.advance(20 * MINUTE);
        const run = await startPersistent({ store, clock }, [task]);
        await clock.flush();
        expect(run.started.map(record => record.trigger)).toEqual(['startup']);
        expect(nextRun(run)).toBe(T0 + 100 * MINUTE + HOUR);
        await run.scheduler.stop();
    });

    it('a daily task restarted every 6 hours still runs daily', async () => {
        const store = createMemoryStateStore();
        const clock = createFakeClock(T0);
        const runs: string[] = [];
        for (let restart = 0; restart < 11; restart++) {
            const run = await session(store, clock, every('1d'), 6 * HOUR);
            runs.push(...run.started.map(record => record.scheduledFor));
        }
        expect(runs).toEqual([iso(T0 + 24 * HOUR), iso(T0 + 48 * HOUR)]);
    });
});
