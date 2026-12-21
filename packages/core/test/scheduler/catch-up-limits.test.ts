import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { createFakeClock, createMemoryStateStore } from '../../src/testing.ts';
import type { TaskDefinition } from '../../src/task/types.ts';
import { local } from '../helpers/local.ts';
import { mirroredStore, startPersistent } from '../helpers/persistence.ts';
import { makeScheduler } from '../helpers/scheduler.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = local(2023, 11, 20, 10);
const iso = (ms: number) => new Date(ms).toISOString();
const task = (schedule: TaskDefinition['schedule'], extra: Partial<TaskDefinition> = {}) =>
    ({ name: 'x', schedule, catchUp: 'once', action: () => 1, ...extra }) as TaskDefinition;

/** Runs `first` from `start` for `runFor`, stops, and starts `next` (default: the same task) `downFor` later. */
async function outage(first: TaskDefinition, runFor: number, downFor: number, next: TaskDefinition = first, start = T0) {
    const { store } = mirroredStore();
    const clock = createFakeClock(start);
    const before = await startPersistent({ store, clock }, [first]);
    await clock.advance(runFor);
    await before.scheduler.stop();
    await clock.advance(downFor);
    return { ...(await startPersistent({ store, clock }, [next])), before };
}

describe('catch-up limits', () => {
    it('counts a catch-up run toward times, which is never exceeded', async () => {
        const run = await outage(task({ minutes: 0, times: 3 }), 2 * HOUR, 150 * MINUTE);
        expect(run.started.map(record => record.trigger)).toEqual(['catch-up']);
        await run.clock.advance(5 * HOUR);
        expect(run.scheduler.get('x')).toMatchObject({ status: 'done', runCount: 3 });
        await run.scheduler.stop();
    });

    it("doesn't count a skipped miss toward times", async () => {
        const run = await outage(task({ minutes: 0, times: 3 }, { catchUp: 'skip' }), 2 * HOUR, 150 * MINUTE);
        await run.clock.advance(5 * HOUR);
        expect(run.scheduler.get('x')).toMatchObject({ status: 'done', runCount: 3 });
        expect(run.started.map(record => record.scheduledFor)).toEqual([iso(T0 + 5 * HOUR)]);
        await run.scheduler.stop();
    });

    it('catchUpWithin finds a recent miss behind an old one, counting one exactly that long ago', async () => {
        const run = await outage(task({ minutes: '*/5' }, { catchUpWithin: '6h' }), 5 * MINUTE, 7 * HOUR);
        expect(run.started).toEqual([expect.objectContaining({ trigger: 'catch-up', scheduledFor: iso(T0 + HOUR + 5 * MINUTE) })]);
        expect(run.scheduler.get('x')).toMatchObject({ catchUp: 'once', catchUpWithinMs: 6 * HOUR });
        await run.scheduler.stop();
    });

    it('treats a miss older than catchUpWithin as skipped', async () => {
        const run = await outage(task({ hours: 3 }, { catchUpWithin: '6h' }), 0, 26 * HOUR);
        expect(run.started).toEqual([]);
        expect(run.skipped).toEqual([{ task: 'x', reason: 'missed', trigger: 'schedule' }]);
        expect(run.messages('warn')).toContain(
            `missed runs: x since ${iso(local(2023, 11, 21, 3))} (older than catchUpWithin, skipped)`
        );
        await run.scheduler.stop();
    });

    it('makes up a window that passed at its latest second, then runs the next window as usual', async () => {
        const window = task({ between: '13:00-15:00' });
        const run = await outage(window, 26 * HOUR, 48 * HOUR);
        expect(run.before.started).toHaveLength(1);
        expect(run.started).toEqual([expect.objectContaining({ trigger: 'catch-up', scheduledFor: iso(local(2023, 11, 21, 15)) })]);
        const next = run.scheduler.get('x')?.nextRunAt?.getTime() ?? 0;
        expect(next).toBeGreaterThanOrEqual(local(2023, 11, 23, 13));
        expect(next).toBeLessThanOrEqual(local(2023, 11, 23, 15));
        await run.scheduler.stop();
    });

    it("doesn't count a window that is still open as missed", async () => {
        const run = await outage(task({ between: '13:00-15:00' }), 26 * HOUR, 2 * HOUR);
        expect(run.started).toEqual([]);
        const next = run.scheduler.get('x')?.nextRunAt?.getTime() ?? 0;
        expect(next).toBeGreaterThanOrEqual(local(2023, 11, 21, 14));
        expect(next).toBeLessThanOrEqual(local(2023, 11, 21, 15));
        await run.scheduler.stop();
    });

    it('makes up a run missed before until, after which the task is done', async () => {
        const run = await outage(task({ minutes: 0, until: local(2023, 11, 20, 12, 30) }), HOUR, 3 * HOUR);
        expect(run.started).toEqual([expect.objectContaining({ trigger: 'catch-up', scheduledFor: iso(T0 + 2 * HOUR) })]);
        await run.clock.flush();
        expect(run.scheduler.get('x')?.status).toBe('done');
        await run.scheduler.stop();
    });

    it('misses nothing before from', async () => {
        const run = await outage(task({ minutes: 0, from: local(2023, 11, 20, 13) }), 30 * MINUTE, 2 * HOUR);
        expect(run.started).toEqual([]);
        expect(run.scheduler.get('x')?.nextRunAt?.getTime()).toBe(local(2023, 11, 20, 13));
        await run.scheduler.stop();
    });

    it('makes up a one-off time that passed while stopped', async () => {
        const at = local(2023, 11, 20, 12);
        const run = await outage(task({ at }), HOUR, 3 * HOUR);
        expect(run.started).toEqual([expect.objectContaining({ trigger: 'catch-up', scheduledFor: iso(at) })]);
        await run.clock.flush();
        expect(run.scheduler.get('x')?.status).toBe('done');
        await run.scheduler.stop();
    });
});

describe('catch-up and other states', () => {
    it('leaves a paused task alone', async () => {
        const { store } = mirroredStore();
        const clock = createFakeClock(T0);
        const first = await startPersistent({ store, clock }, [task({ minutes: 0 })]);
        first.scheduler.pause('x');
        await first.scheduler.stop();
        await clock.advance(5 * HOUR);
        const second = await startPersistent({ store, clock }, [task({ minutes: 0 })]);
        expect(second.started).toEqual([]);
        expect(second.skipped).toEqual([]);
        second.scheduler.resume('x');
        await clock.flush();
        expect(second.started).toEqual([]);
        expect(second.scheduler.get('x')?.nextRunAt?.getTime()).toBe(T0 + 6 * HOUR);
        await second.scheduler.stop();
    });

    it('decides for a task added after start', async () => {
        const { store } = mirroredStore();
        const clock = createFakeClock(T0);
        const first = await startPersistent({ store, clock }, [task({ minutes: 0 })]);
        await clock.advance(HOUR);
        await first.scheduler.stop();
        await clock.advance(2 * HOUR);
        const second = await startPersistent({ store, clock }, []);
        second.scheduler.add(task({ minutes: 0 }));
        await clock.flush();
        expect(second.started).toEqual([expect.objectContaining({ trigger: 'catch-up', scheduledFor: iso(T0 + 2 * HOUR) })]);
        expect(second.messages('warn')).toContain(`missed runs: x since ${iso(T0 + 2 * HOUR)} (made up)`);
        await second.scheduler.stop();
    });

    it("finds nothing missed when the clock went backwards", async () => {
        const store = createMemoryStateStore();
        const first = await startPersistent({ store, clock: createFakeClock(T0) }, [task({ minutes: 0 })]);
        await first.clock.advance(3 * HOUR);
        await first.scheduler.stop();
        const second = await startPersistent({ store, clock: createFakeClock(T0 - 24 * HOUR) }, [task({ minutes: 0 })]);
        expect(second.started).toEqual([]);
        expect(second.messages().filter(line => line.startsWith('missed runs'))).toEqual([]);
        await second.scheduler.stop();
    });

    it('disables a task whose schedule has no next run, and start() still completes', async () => {
        // 2100 is not a leap year, so from March 2097 the next February 29 is past the search horizon.
        const store = createMemoryStateStore();
        const leap = task({ daysOfMonth: 29, months: 'Feb' });
        const first = await startPersistent({ store, clock: createFakeClock(local(2097, 3, 1)) }, [leap]);
        await first.scheduler.stop();
        const second = await startPersistent({ store, clock: first.clock }, [leap]);
        expect(second.scheduler.get('x')?.status).toBe('disabled');
        expect(second.errors).toEqual([expect.objectContaining({ code: ErrorCode.NO_NEXT_RUN, task: 'x' })]);
        await second.scheduler.stop();
    });

    it("warns that catchUp: 'once' can't find missed runs without a state store", async () => {
        const { scheduler, logs } = makeScheduler();
        await scheduler.add(task({ minutes: 0 })).add(task({ minutes: 0 }, { name: 'y', catchUp: 'skip' })).start();
        expect(logs.filter(entry => entry.level === 'warn').map(entry => entry.message)).toEqual([
            "catchUp: 'once' finds missed runs only with a state store, so nothing is made up for: x"
        ]);
        await scheduler.stop();
    });
});
