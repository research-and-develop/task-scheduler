import { describe, expect, it } from 'vitest';
import { deferred, makeScheduler } from '../helpers/scheduler.ts';
import { local, wall } from '../helpers/local.ts';

// The fake clock starts on Monday 2023-11-20 at 10:00.

describe('times: occurrences counted by the planner', () => {
    it('a cron task runs `times` times, then is done', async () => {
        const { scheduler, clock } = makeScheduler();
        const ran: string[] = [];
        scheduler.add({ name: 'job', schedule: { minutes: '*/15', times: 3 }, action: ctx => void ran.push(wall(ctx.run.scheduledFor)!) });
        await scheduler.start();
        await clock.advance('2h');
        expect(ran).toEqual(['2023-11-20 10:15:00', '2023-11-20 10:30:00', '2023-11-20 10:45:00']);
        expect(scheduler.get('job')).toMatchObject({ status: 'done', runCount: 3 });
        expect(scheduler.get('job')?.nextRunAt).toBeUndefined();
    });

    it('occurrences skipped by overlap still count', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        const skipped: string[] = [];
        let runs = 0;
        scheduler.add({ name: 'slow', schedule: { minutes: '*/15', times: 3 }, action: () => (runs++, gate.promise) });
        scheduler.on('run:skipped', event => skipped.push(event.reason));
        await scheduler.start();
        await clock.advance('50m'); // fires at :15, :30 (skipped) and :45 (skipped)
        gate.resolve();
        await clock.advance('2h');
        expect(runs).toBe(1);
        expect(skipped).toEqual(['overlap', 'overlap']);
        expect(scheduler.get('slow')?.status).toBe('done');
    });

    it('startup and manual runs do not count', async () => {
        const { scheduler, clock } = makeScheduler();
        const triggers: string[] = [];
        scheduler.add({ name: 'job', schedule: { hours: 12, times: 1 }, runOnStart: true, action: ctx => void triggers.push(ctx.run.trigger) });
        await scheduler.start();
        await clock.flush();
        await scheduler.trigger('job');
        await clock.advance('1d');
        expect(triggers).toEqual(['startup', 'manual', 'schedule']);
        expect(scheduler.get('job')?.status).toBe('done');
    });

    it('the last occurrence leaves the task done while it runs; status shows running until it ends', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        scheduler.add({ name: 'job', schedule: { hours: 11, times: 1 }, action: () => gate.promise });
        await scheduler.start();
        await clock.advanceTo(local(2023, 11, 20, 11));
        expect(scheduler.get('job')?.status).toBe('running');
        gate.resolve();
        await clock.flush();
        expect(scheduler.get('job')?.status).toBe('done');
    });

    it('an every task learns it is done when its last run ends and it is planned again', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        let runs = 0;
        scheduler.add({ name: 'every', schedule: { every: '10m', times: 2 }, action: () => (++runs === 2 ? gate.promise : undefined) });
        await scheduler.start();
        await clock.advance('20m');
        expect(runs).toBe(2);
        expect(scheduler.get('every')?.status).toBe('running');
        gate.resolve();
        await clock.flush();
        expect(scheduler.get('every')).toMatchObject({ status: 'done', runCount: 2 });
        await clock.advance('1h');
        expect(runs).toBe(2);
    });
});

describe('from and until in the scheduler', () => {
    it('an every task with a future from runs first at from', async () => {
        const { scheduler, clock } = makeScheduler();
        const ran: string[] = [];
        scheduler.add({ name: 'job', schedule: { every: '1h', from: '2023-11-21T09:00' }, action: ctx => void ran.push(wall(ctx.run.scheduledFor)!) });
        await scheduler.start();
        expect(wall(scheduler.get('job')?.nextRunAt ?? null)).toBe('2023-11-21 09:00:00');
        await clock.advanceTo(local(2023, 11, 21, 11));
        expect(ran).toEqual(['2023-11-21 09:00:00', '2023-11-21 10:00:00', '2023-11-21 11:00:00']);
    });

    it('a task is done once until has passed', async () => {
        const { scheduler, clock } = makeScheduler();
        let runs = 0;
        scheduler.add({ name: 'job', schedule: { hours: '*', until: '2023-11-20T12:00' }, action: () => void runs++ });
        await scheduler.start();
        await clock.advance('1d');
        expect(runs).toBe(2); // 11:00 and 12:00
        expect(scheduler.get('job')?.status).toBe('done');
    });

    it('runOnStart is left out once until has passed, and the task is done', async () => {
        const { scheduler, clock } = makeScheduler();
        let runs = 0;
        scheduler.add({ name: 'late', schedule: { every: '1h', until: '2023-11-01' }, runOnStart: true, action: () => void runs++ });
        await scheduler.start();
        await clock.flush();
        expect(runs).toBe(0);
        expect(scheduler.get('late')?.status).toBe('done');
    });

    it('runOnStart ignores from', async () => {
        const { scheduler, clock } = makeScheduler();
        const triggers: string[] = [];
        scheduler.add({ name: 'early', schedule: { hours: 9, from: '2024-01-01' }, runOnStart: true, action: ctx => void triggers.push(ctx.run.trigger) });
        await scheduler.start();
        await clock.flush();
        expect(triggers).toEqual(['startup']);
        expect(wall(scheduler.get('early')?.nextRunAt ?? null)).toBe('2024-01-01 09:00:00');
    });
});
