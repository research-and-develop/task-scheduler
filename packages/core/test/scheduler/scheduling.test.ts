import { describe, expect, it, vi } from 'vitest';
import { local, wall } from '../helpers/local.ts';
import { deferred, makeScheduler } from '../helpers/scheduler.ts';

describe('scheduling', () => {
    it('interval: first run one interval after start, then one interval after each run finishes', async () => {
        const { scheduler, clock } = makeScheduler();
        const startedAt: number[] = [];
        const release = deferred();
        let calls = 0;
        scheduler.add({
            name: 'tick',
            schedule: { every: '10s' },
            action: async () => {
                startedAt.push(clock.now());
                if (++calls === 2) await release.promise; // second run takes a while
            }
        });
        const t0 = clock.now();
        await scheduler.start();
        await clock.advance('20s');
        expect(startedAt).toEqual([t0 + 10_000, t0 + 20_000]);
        await clock.advance('15s'); // the second run is still going: no overlap
        expect(startedAt).toHaveLength(2);
        release.resolve();
        await clock.flush();
        await clock.advance('10s');
        expect(startedAt).toEqual([t0 + 10_000, t0 + 20_000, t0 + 45_000]);
    });

    it('runOnStart runs once at start, then follows the schedule', async () => {
        const { scheduler, clock } = makeScheduler();
        const triggers: string[] = [];
        scheduler.add({ name: 'a', schedule: { every: '1m' }, runOnStart: true, action: ctx => void triggers.push(ctx.run.trigger) });
        await scheduler.start();
        await clock.flush();
        expect(triggers).toEqual(['startup']);
        await clock.advance('1m');
        expect(triggers).toEqual(['startup', 'schedule']);
    });

    it('cron: runs at each matching wall-clock time', async () => {
        const { scheduler, clock } = makeScheduler({ start: local(2023, 11, 20, 8) });
        const at: string[] = [];
        scheduler.add({ name: 'twice', schedule: { hours: '9,17', days: 'weekdays' }, action: () => void at.push(wall(clock.now())!) });
        await scheduler.start();
        await clock.advanceTo(local(2023, 11, 28, 0));
        expect(at).toEqual([
            '2023-11-20 09:00:00', '2023-11-20 17:00:00',
            '2023-11-21 09:00:00', '2023-11-21 17:00:00',
            '2023-11-22 09:00:00', '2023-11-22 17:00:00',
            '2023-11-23 09:00:00', '2023-11-23 17:00:00',
            '2023-11-24 09:00:00', '2023-11-24 17:00:00',
            '2023-11-27 09:00:00', '2023-11-27 17:00:00'
        ]);
    });

    it('window: exactly one run per allowed day, inside the window', async () => {
        const { scheduler, clock } = makeScheduler({ start: local(2023, 11, 20, 0) });
        const at: number[] = [];
        scheduler.add({ name: 'human', schedule: { between: '09:00-11:30', days: 'Mon,Wed,Fri' }, action: () => void at.push(clock.now()) });
        await scheduler.start();
        await clock.advanceTo(local(2023, 12, 4, 0));
        expect(at.map(t => wall(t)!.slice(0, 10))).toEqual([
            '2023-11-20', '2023-11-22', '2023-11-24', '2023-11-27', '2023-11-29', '2023-12-01'
        ]);
        for (const t of at) {
            const time = wall(t)!.slice(11);
            expect(time >= '09:00:00' && time <= '11:30:00').toBe(true);
        }
    });

    it('once: runs at its time, then is done', async () => {
        const { scheduler, clock } = makeScheduler();
        const run = vi.fn();
        scheduler.add({ name: 'later', schedule: { at: new Date(clock.now() + 3_600_000) }, action: run });
        scheduler.add({ name: 'past', schedule: { at: new Date(clock.now() - 1) }, action: run });
        await scheduler.start();
        expect(scheduler.get('past')?.status).toBe('done');
        await clock.advance('2h');
        expect(run).toHaveBeenCalledTimes(1);
        expect(scheduler.get('later')).toMatchObject({ status: 'done', runCount: 1 });
        expect(scheduler.get('later')).not.toHaveProperty('nextRunAt');
    });

    it('records scheduledFor and passes the trigger to the action', async () => {
        const { scheduler, clock } = makeScheduler({ start: local(2023, 11, 20, 8, 59, 59) });
        scheduler.add({ name: 'nine', schedule: { hours: 9 }, action: ctx => ctx.run.scheduledFor.getTime() });
        await scheduler.start();
        await clock.advance('1s');
        const [run] = (await scheduler.history({ task: 'nine' })).runs;
        expect(run).toMatchObject({ trigger: 'schedule', scheduledFor: new Date(local(2023, 11, 20, 9)).toISOString(), outcome: 'success' });
    });

    it('keeps running after failures', async () => {
        const { scheduler, clock } = makeScheduler();
        let calls = 0;
        scheduler.add({
            name: 'flaky',
            schedule: { every: '1s' },
            action: () => {
                calls++;
                throw new Error('nope');
            }
        });
        await scheduler.start();
        await clock.advance('5s');
        expect(calls).toBe(5);
        expect(scheduler.get('flaky')).toMatchObject({ runCount: 5, status: 'idle', lastRun: { outcome: 'failure' } });
    });

    it('history() is newest first and filterable', async () => {
        const { scheduler, clock } = makeScheduler();
        let n = 0;
        scheduler.add({ name: 'a', schedule: { every: '1s' }, action: () => (++n % 2 === 0 ? new Error('even') : n) });
        await scheduler.start();
        await clock.advance('4s');
        const all = (await scheduler.history()).runs;
        expect(all.map(r => r.outcome)).toEqual(['failure', 'success', 'failure', 'success']);
        expect((await scheduler.history({ outcome: 'failure', limit: 1 })).runs).toHaveLength(1);
    });
});
