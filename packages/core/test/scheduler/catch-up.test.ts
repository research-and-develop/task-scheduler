import { describe, expect, it } from 'vitest';
import { createFakeClock, simulateCrash } from '../../src/testing.ts';
import type { TaskDefinition } from '../../src/task/types.ts';
import { local } from '../helpers/local.ts';
import { mirroredStore, startPersistent } from '../helpers/persistence.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = local(2023, 11, 20, 10);
const iso = (ms: number) => new Date(ms).toISOString();
const hourly = (extra: Partial<TaskDefinition> = {}) =>
    ({ name: 'x', schedule: { minutes: 0 }, action: () => 1, ...extra }) as TaskDefinition;
const hanging = (extra: Partial<TaskDefinition> = {}) => hourly({ action: () => new Promise(() => {}), ...extra });

/** Runs `task` from 10:00 for `runFor`, stops, and starts again `downFor` later with `next` (default: the same task). */
async function outage(task: TaskDefinition, runFor: number, downFor: number, next: TaskDefinition = task) {
    const { store, saved } = mirroredStore();
    const clock = createFakeClock(T0);
    const first = await startPersistent({ store, clock }, [task]);
    await clock.advance(runFor);
    await first.scheduler.stop();
    await clock.advance(downFor);
    const second = await startPersistent({ store, clock }, [next]);
    const state = async () => {
        await clock.flush();
        return saved.get('x') ?? {};
    };
    return { ...second, store, state };
}

const nextRun = (run: { scheduler: { get(name: string): { nextRunAt?: Date } | undefined } }) =>
    run.scheduler.get('x')?.nextRunAt?.getTime();

describe('the catch-up decision at start', () => {
    it('plans as usual when nothing was missed', async () => {
        const run = await outage(hourly({ catchUp: 'once' }), HOUR, 30 * MINUTE);
        expect(run.started).toEqual([]);
        expect(run.skipped).toEqual([]);
        expect(run.messages().filter(line => line.startsWith('missed runs'))).toEqual([]);
        expect(nextRun(run)).toBe(T0 + 2 * HOUR);
        await run.scheduler.stop();
    });

    it("with 'skip', reports what was missed and plans from now", async () => {
        const run = await outage(hourly(), HOUR, 150 * MINUTE);
        expect(run.started).toEqual([]);
        expect(run.skipped).toEqual([{ task: 'x', reason: 'missed', trigger: 'schedule' }]);
        expect(run.messages('warn')).toContain(`missed runs: x since ${iso(T0 + 2 * HOUR)} (skipped)`);
        expect(nextRun(run)).toBe(T0 + 4 * HOUR);
        expect(await run.state()).toMatchObject({ coveredUntil: T0 + 210 * MINUTE, occurrences: 1 });
        await run.scheduler.stop();
    });

    it("with 'once', makes up everything missed with one run, then plans", async () => {
        const run = await outage(hourly({ catchUp: 'once' }), HOUR, 150 * MINUTE);
        expect(run.started).toEqual([expect.objectContaining({ trigger: 'catch-up', scheduledFor: iso(T0 + 2 * HOUR) })]);
        expect(run.skipped).toEqual([]);
        expect(run.messages('warn')).toContain(`missed runs: x since ${iso(T0 + 2 * HOUR)} (made up)`);
        const state = await run.state();
        expect(state).toMatchObject({
            occurrences: 2,
            lastScheduledFor: T0 + 2 * HOUR,
            catchUpTried: T0 + 2 * HOUR,
            coveredUntil: T0 + 210 * MINUTE
        });
        expect(state.openSince).toBeUndefined();
        expect(nextRun(run)).toBe(T0 + 4 * HOUR);
        expect((await run.scheduler.history({ trigger: 'catch-up' })).runs).toHaveLength(1);
        await run.clock.advance(HOUR);
        expect(run.started.map(record => record.trigger)).toEqual(['catch-up', 'schedule']);
        await run.scheduler.stop();
    });

    it('makes up a run cancelled at the end of the grace period', async () => {
        let calls = 0;
        const task = hourly({ catchUp: 'once', action: () => (++calls === 1 ? new Promise(() => {}) : 1) });
        const { store } = mirroredStore();
        const clock = createFakeClock(T0);
        const first = await startPersistent({ store, clock }, [task]);
        await clock.advance(HOUR);
        const stopping = first.scheduler.stop({ gracePeriod: '1s' });
        await clock.advance(1000);
        await stopping;
        expect(first.started.map(record => record.trigger)).toEqual(['schedule']);
        await clock.advance(5 * MINUTE);

        const second = await startPersistent({ store, clock }, [task]);
        await clock.flush();
        expect(second.started).toEqual([expect.objectContaining({ trigger: 'catch-up', scheduledFor: iso(T0 + HOUR) })]);
        expect(second.scheduler.get('x')?.lastSuccess?.trigger).toBe('catch-up');
        await second.scheduler.stop();
    });

    it("makes up a run a crash cut short once; cut short again, it's reported and never run again", async () => {
        const { store, saved } = mirroredStore();
        const clock = createFakeClock(T0);
        const task = hanging({ catchUp: 'once' });
        const first = await startPersistent({ store, clock }, [task]);
        await clock.advance(HOUR);
        await simulateCrash(first.scheduler);
        await clock.advance(MINUTE);

        const second = await startPersistent({ store, clock }, [task]);
        expect(second.started).toEqual([expect.objectContaining({ trigger: 'catch-up', scheduledFor: iso(T0 + HOUR) })]);
        await clock.flush();
        expect(saved.get('x')).toMatchObject({ openSince: T0 + HOUR, catchUpTried: T0 + HOUR, occurrences: 1 });
        await simulateCrash(second.scheduler);
        await clock.advance(MINUTE);

        const third = await startPersistent({ store, clock }, [task]);
        expect(third.started).toEqual([]);
        expect(third.skipped).toEqual([{ task: 'x', reason: 'missed', trigger: 'schedule' }]);
        expect(third.messages('warn')).toContain(
            `missed runs: x since ${iso(T0 + HOUR)} (its catch-up run was cut short too, so it isn't run again)`
        );
        await third.scheduler.stop();

        const fourth = await startPersistent({ store, clock }, [task]);
        expect(fourth.started).toEqual([]);
        expect(fourth.messages().filter(line => line.startsWith('missed runs'))).toEqual([]);
        await fourth.scheduler.stop();
    });

    it('never moves lastScheduledFor back when it makes up an older occurrence', async () => {
        const { store, saved } = mirroredStore();
        const clock = createFakeClock(T0);
        const task = hanging({ catchUp: 'once', overlap: 'allow' });
        const first = await startPersistent({ store, clock }, [task]);
        await clock.advance(2 * HOUR);
        await simulateCrash(first.scheduler);
        await clock.advance(MINUTE);

        const second = await startPersistent({ store, clock }, [task]);
        expect(second.started).toEqual([expect.objectContaining({ trigger: 'catch-up', scheduledFor: iso(T0 + HOUR) })]);
        await clock.flush();
        expect(saved.get('x')).toMatchObject({ lastScheduledFor: T0 + 2 * HOUR, occurrences: 2 });
        await simulateCrash(second.scheduler);
    });
});

describe('catch-up and runOnStart', () => {
    it('the catch-up run replaces the startup run', async () => {
        const run = await outage(hourly({ catchUp: 'once', runOnStart: true }), HOUR, 150 * MINUTE);
        expect(run.started.map(record => record.trigger)).toEqual(['catch-up']);
        await run.scheduler.stop();
    });

    it("with 'skip', the startup run runs and nothing is reported", async () => {
        const run = await outage(hourly({ runOnStart: true }), HOUR, 150 * MINUTE);
        expect(run.started.map(record => record.trigger)).toEqual(['startup']);
        expect(run.skipped).toEqual([]);
        expect(run.messages().filter(line => line.startsWith('missed runs'))).toEqual([]);
        expect(nextRun(run)).toBe(T0 + 4 * HOUR);
        await run.scheduler.stop();
    });
});
