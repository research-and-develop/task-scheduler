import { describe, expect, it } from 'vitest';
import { ErrorCode, ScheduleError } from '../../src/errors.ts';
import type { TaskSnapshot } from '../../src/task/snapshot.ts';
import { deferred, makeScheduler } from '../helpers/scheduler.ts';
import { local, wall } from '../helpers/local.ts';

// The fake clock starts on Monday 2023-11-20 at 10:00.
const next = (snapshot: TaskSnapshot | undefined) => wall(snapshot?.nextRunAt ?? null);
const fail = () => {
    throw new Error('x');
};

describe('update(name, patch)', () => {
    it('changes the schedule and plans the next run from it, returning and announcing the new snapshot', async () => {
        const { scheduler } = makeScheduler();
        const announced: TaskSnapshot[] = [];
        scheduler.add({ name: 'job', schedule: { hours: 12 }, action: () => 1 });
        scheduler.on('task:updated', snapshot => announced.push(snapshot));
        await scheduler.start();
        expect(next(scheduler.get('job'))).toBe('2023-11-20 12:00:00');
        const updated = scheduler.update('job', { schedule: { hours: 11 } });
        expect(next(updated)).toBe('2023-11-20 11:00:00');
        expect(announced).toEqual([updated]);
    });

    it('works before start(); the graph is checked by start()', async () => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'child', schedule: { every: '1h' }, action: () => 1 });
        scheduler.update('child', { schedule: null, after: 'missing' });
        await expect(scheduler.start()).rejects.toMatchObject({ code: ErrorCode.UNKNOWN_PARENT });
    });

    it('keeps the run count, history, the failure count and the last run', async () => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'job', schedule: { every: '1h' }, pauseAfterFailures: 2, action: fail });
        await scheduler.start();
        const record = await scheduler.trigger('job');
        const updated = scheduler.update('job', { schedule: { every: '2h' }, timeout: '5s' });
        expect(updated).toMatchObject({ runCount: 1, lastRun: record });
        expect((await scheduler.history({ task: 'job' })).runs).toHaveLength(1);
        await scheduler.trigger('job'); // the second failure in a row: the count was kept
        expect(scheduler.get('job')?.status).toBe('paused');
    });

    describe('atomic: if anything throws, nothing changes', () => {
        it.each<[string, Record<string, unknown>, unknown]>([
            ['an invalid schedule', { schedule: { hours: 25 } }, ScheduleError],
            ['an invalid task', { timeout: 'soon' }, expect.objectContaining({ code: ErrorCode.INVALID_TASK })],
            ['a malformed patch', { name: 'other' }, expect.objectContaining({ code: ErrorCode.INVALID_ARGUMENT })],
            ['an unknown parent', { schedule: null, after: 'ghost' }, expect.objectContaining({ code: ErrorCode.UNKNOWN_PARENT })],
            ['a dependency cycle', { schedule: null, after: 'child' }, expect.objectContaining({ code: ErrorCode.DEPENDENCY_CYCLE })]
        ])('%s', async (_, patch, error) => {
            const { scheduler } = makeScheduler();
            scheduler.add({ name: 'job', schedule: { hours: 12 }, action: () => 1 }).add({ name: 'child', after: 'job', action: () => 1 });
            await scheduler.start();
            const before = scheduler.get('job');
            expect(() => scheduler.update('job', patch as never)).toThrow(error as never);
            expect(scheduler.get('job')).toEqual(before);
        });
    });

    it('throws UNKNOWN_TASK for an unknown task, and INVALID_STATE once the scheduler stops', async () => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'job', schedule: { every: '1h' }, action: () => 1 });
        await scheduler.start();
        expect(() => scheduler.update('nope', { timeout: '1s' })).toThrow(expect.objectContaining({ code: ErrorCode.UNKNOWN_TASK }));
        await scheduler.stop();
        expect(() => scheduler.update('job', { timeout: '1s' })).toThrow(expect.objectContaining({ code: ErrorCode.INVALID_STATE }));
    });

    describe('a changed trigger', () => {
        it('drops queued dependency runs (run:skipped, updated), clears fan-in and keeps a pending retry', async () => {
            const { scheduler, clock } = makeScheduler();
            const gate = deferred();
            const skipped: string[] = [];
            let childRuns = 0;
            scheduler
                .add({ name: 'a', schedule: { every: '1d' }, action: () => 'a' })
                .add({ name: 'b', schedule: { every: '1d' }, action: () => 'b' })
                .add({ name: 'child', after: 'a', overlap: 'queue', action: () => (++childRuns === 1 ? gate.promise : undefined) });
            scheduler.on('run:skipped', event => skipped.push(`${event.task}: ${event.reason}`));
            await scheduler.start();
            await scheduler.trigger('a'); // child runs, held by the gate
            await scheduler.trigger('a'); // queued
            await scheduler.trigger('a'); // queued
            scheduler.update('child', { after: ['a', 'b'] });
            expect(skipped).toEqual(['child: updated', 'child: updated']);
            await scheduler.trigger('a'); // fan-in now: waits for b
            gate.resolve();
            await clock.flush();
            expect(childRuns).toBe(1);
            await scheduler.trigger('b');
            await clock.flush();
            expect(childRuns).toBe(2);
        });

        it('clears fan-in collected under the old trigger', async () => {
            const { scheduler, clock } = makeScheduler();
            let runs = 0;
            scheduler
                .add({ name: 'a', schedule: { every: '1d' }, action: () => 1 })
                .add({ name: 'b', schedule: { every: '1d' }, action: () => 2 })
                .add({ name: 'child', after: ['a', 'b'], action: () => void runs++ });
            await scheduler.start();
            await scheduler.trigger('a');
            scheduler.update('child', { when: 'finished' });
            await scheduler.trigger('b');
            await clock.flush();
            expect(runs).toBe(0); // a's earlier success was cleared
        });

        it('a pending retry stays armed and its sequence goes on', async () => {
            const { scheduler, clock } = makeScheduler();
            let attempts = 0;
            scheduler.add({ name: 'job', schedule: { hours: 12 }, retry: { attempts: 2, delay: '1m' }, action: () => (++attempts === 1 ? fail() : 'ok') });
            await scheduler.start();
            const result = scheduler.trigger('job');
            await clock.flush();
            scheduler.update('job', { schedule: { hours: 15 } });
            await clock.advance('2m');
            expect(await result).toMatchObject({ attempt: 2, outcome: 'success' });
        });

        it('counts times from 0 again', async () => {
            const { scheduler, clock } = makeScheduler();
            let runs = 0;
            scheduler.add({ name: 'job', schedule: { minutes: '*/10', times: 2 }, action: () => void runs++ });
            await scheduler.start();
            await clock.advance('30m');
            expect(scheduler.get('job')?.status).toBe('done');
            scheduler.update('job', { schedule: { minutes: '*/15', times: 2 } });
            await clock.advance('1h');
            expect(runs).toBe(4);
        });

        it('switches a scheduled task to after, and back', async () => {
            const { scheduler, clock } = makeScheduler();
            const triggers: string[] = [];
            scheduler
                .add({ name: 'parent', schedule: { every: '1d' }, action: () => 1 })
                .add({ name: 'job', schedule: { minutes: '*/5' }, action: ctx => void triggers.push(ctx.run.trigger) });
            await scheduler.start();
            scheduler.update('job', { schedule: null, after: 'parent' });
            expect(scheduler.get('job')?.nextRunAt).toBeUndefined();
            await clock.advance('1h');
            await scheduler.trigger('parent');
            await clock.flush();
            expect(triggers).toEqual(['dependency']);
            scheduler.update('job', { after: null, schedule: { minutes: '*/30' } });
            expect(next(scheduler.get('job'))).toBe('2023-11-20 11:30:00');
        });
    });

    it('a bounds-only change plans again but keeps the count: raising times from 4 to 6 after 3 gives 3 more', async () => {
        const { scheduler, clock } = makeScheduler();
        let runs = 0;
        scheduler.add({ name: 'job', schedule: { minutes: '*/10', times: 4 }, action: () => void runs++ });
        await scheduler.start();
        await clock.advance('35m');
        expect(runs).toBe(3);
        scheduler.update('job', { schedule: { minutes: '*/10', times: 6 } });
        await clock.advance('2h');
        expect(runs).toBe(6);
    });

    it('an unchanged trigger leaves the planned run alone: a window keeps its random pick', async () => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'job', schedule: { between: '14:00-18:00' }, action: () => 1 });
        await scheduler.start();
        const planned = next(scheduler.get('job'));
        for (let i = 0; i < 5; i++) scheduler.update('job', { timeout: `${i + 1}s`, group: 'g' });
        expect(next(scheduler.get('job'))).toBe(planned);
    });

    it('applies from the next attempt; a run in progress keeps its definition', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        const ran: string[] = [];
        scheduler.add({
            name: 'job',
            schedule: { every: '1d' },
            overlap: 'queue',
            args: 'old',
            action: async ctx => {
                ran.push(`v1 ${ctx.args}`);
                await gate.promise;
            }
        });
        await scheduler.start();
        void scheduler.trigger('job');
        void scheduler.trigger('job'); // queued
        await clock.flush();
        scheduler.update('job', { args: 'new', action: ctx => void ran.push(`v2 ${ctx.args}`) });
        gate.resolve();
        await scheduler.settled();
        expect(ran).toEqual(['v1 old', 'v2 new']);
    });

    it('retry decisions use the policy current when an attempt ends', async () => {
        const { scheduler, clock } = makeScheduler();
        let attempts = 0;
        scheduler.add({
            name: 'job',
            schedule: { every: '1d' },
            retry: { attempts: 5, delay: '1m' },
            action: () => {
                attempts++;
                fail();
            }
        });
        await scheduler.start();
        const result = scheduler.trigger('job');
        await clock.flush();
        scheduler.update('job', { retry: null }); // the waiting retry stays; after it, no more
        await clock.advance('10m');
        expect(await result).toMatchObject({ attempt: 2 });
        expect(attempts).toBe(2);
    });

    it('a paused task stays paused and unplanned', async () => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'job', schedule: { hours: 12 }, action: () => 1 });
        await scheduler.start();
        scheduler.pause('job');
        const updated = scheduler.update('job', { schedule: { hours: 11 } });
        expect(updated.status).toBe('paused');
        expect(updated.nextRunAt).toBeUndefined();
        scheduler.resume('job');
        expect(next(scheduler.get('job'))).toBe('2023-11-20 11:00:00');
    });
});

describe('regressions found while building update()', () => {
    it('an update of an every task while it runs re-plans when the run ends, counting from then', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        scheduler.add({ name: 'job', schedule: { every: '1h' }, action: () => gate.promise });
        await scheduler.start();
        await clock.advance('1h'); // 11:00: the run starts and holds
        scheduler.update('job', { schedule: { every: '30m' } });
        expect(scheduler.get('job')?.nextRunAt).toBeUndefined();
        await clock.advanceTo(local(2023, 11, 20, 11, 10));
        gate.resolve();
        await clock.flush();
        expect(next(scheduler.get('job'))).toBe('2023-11-20 11:40:00');
    });

    it.each(['running', 'retrying'] as const)('an update of a cron task while %s is still re-armed', async state => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        scheduler.add({
            name: 'job',
            schedule: { hours: 12 },
            retry: { attempts: 2, delay: '1h' },
            action: () => (state === 'running' ? gate.promise : fail())
        });
        await scheduler.start();
        void scheduler.trigger('job');
        await clock.flush();
        expect(scheduler.get('job')?.status).toBe(state);
        scheduler.update('job', { schedule: { hours: 15 } });
        expect(next(scheduler.get('job'))).toBe('2023-11-20 15:00:00');
        gate.resolve();
    });

    it('a change to runOnStart only plans nothing again and causes no run', async () => {
        const { scheduler, clock } = makeScheduler();
        let runs = 0;
        scheduler.add({ name: 'job', schedule: { between: '14:00-18:00' }, action: () => void runs++ });
        await scheduler.start();
        const planned = next(scheduler.get('job'));
        const scheduled: string[] = [];
        scheduler.on('task:scheduled', event => scheduled.push(event.task));
        scheduler.update('job', { runOnStart: true });
        await clock.flush();
        expect(runs).toBe(0);
        expect(scheduled).toEqual([]);
        expect(next(scheduler.get('job'))).toBe(planned);
    });

    it('an update re-enables a task the runaway guard disabled', async () => {
        const { scheduler, clock, errors } = makeScheduler();
        scheduler.add({ name: 'loop', schedule: { hours: 12 }, overlap: 'allow', action: () => 1 });
        await scheduler.start();
        for (let i = 0; i < 1001; i++) void scheduler.trigger('loop');
        await clock.flush();
        expect(scheduler.get('loop')?.status).toBe('disabled');
        expect(errors.map(error => (error as { code?: string }).code)).toContain(ErrorCode.RUNAWAY_TASK);
        const updated = scheduler.update('loop', { overlap: 'skip' });
        expect(updated.status).toBe('idle');
        expect(next(updated)).toBe('2023-11-20 12:00:00');
        await clock.advance('3h');
        expect(scheduler.get('loop')?.runCount).toBeGreaterThan(1000);
    });
});
