/**
 * One test per bug in the previous implementation. Several of these used to hang the process
 * (synchronous infinite loops) or crash it, so they were skipped in the old suite.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, ScheduleError } from '../../src/errors.ts';
import { silentLogger } from '../../src/log/logger.ts';
import { createScheduler } from '../../src/scheduler/create-scheduler.ts';
import { local, wall } from '../helpers/local.ts';
import { makePersistent, mirroredStore } from '../helpers/persistence.ts';
import { makeScheduler } from '../helpers/scheduler.ts';

describe('regressions from the previous scheduler', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('bug 1: a time window that already passed today no longer loops forever', async () => {
        const { scheduler, clock } = makeScheduler({ start: local(2023, 11, 20, 16) });
        const at: string[] = [];
        scheduler.add({ name: 'w', schedule: { between: '09:00-11:00', days: ['Tuesday'] }, action: () => void at.push(wall(clock.now())!) });
        await scheduler.start();
        expect(wall(scheduler.get('w')!.nextRunAt!)?.slice(0, 10)).toBe('2023-11-21');
        await clock.advanceTo(local(2023, 11, 22));
        expect(at).toHaveLength(1);
    });

    it('bug 2: a window that passed on the last day of the month moves to the 1st (used to hang)', async () => {
        const { scheduler, clock } = makeScheduler({ start: local(2026, 11, 30, 11), random: () => 0 });
        scheduler.add({ name: 'w', schedule: { between: '09:00-10:00', days: '*' }, action: () => 1 });
        await scheduler.start();
        expect(wall(scheduler.get('w')!.nextRunAt!)).toBe('2026-12-01 09:00:00');
        await clock.advanceTo(local(2026, 12, 2));
        expect(scheduler.get('w')?.runCount).toBe(1);
    });

    it('bug 3: short day names work in cron-like schedules (used to hang)', async () => {
        const { scheduler } = makeScheduler({ start: local(2023, 11, 20, 12) });
        scheduler.add({ name: 'c', schedule: { days: 'Mon,Wed', hours: 3 }, action: () => 1 });
        await scheduler.start();
        expect(wall(scheduler.get('c')!.nextRunAt!)).toBe('2023-11-22 03:00:00');
    });

    it('bug 3b: unreadable field values are rejected when the task is added, not looped on later', () => {
        const { scheduler } = makeScheduler();
        expect(() => scheduler.add({ name: 'x', schedule: { hours: 'x' }, action: () => 1 })).toThrow(ScheduleError);
        expect(() => scheduler.add({ name: 'y', schedule: { minutes: 75 }, action: () => 1 })).toThrow(ScheduleError);
    });

    it('bug 3c: days given as an array are honoured, not treated as every day', async () => {
        const { scheduler } = makeScheduler({ start: local(2023, 11, 20, 12) });
        scheduler.add({ name: 'sun', schedule: { days: ['Sunday'], hours: 9 }, action: () => 1 });
        await scheduler.start();
        expect(wall(scheduler.get('sun')!.nextRunAt!)).toBe('2023-11-26 09:00:00');
    });

    it('bug 4: a run-on-start task that throws runs once, not in an endless retry loop', async () => {
        const { scheduler, clock } = makeScheduler();
        const action = vi.fn(() => {
            throw new Error('database down');
        });
        scheduler.add({ name: 'boot', schedule: { every: '1h' }, runOnStart: true, action });
        await scheduler.start();
        await clock.flush();
        await clock.advance('59m');
        expect(action).toHaveBeenCalledTimes(1);
        expect(scheduler.get('boot')).toMatchObject({ runCount: 1, status: 'idle', lastRun: { outcome: 'failure' } });
        await clock.advance('1m');
        expect(action).toHaveBeenCalledTimes(2);
    });

    it('bug 5: delays longer than 24.8 days wait on the real system clock instead of firing at once', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
        const action = vi.fn();
        const scheduler = createScheduler({ logger: silentLogger }).add({
            name: 'monthly',
            schedule: { at: new Date('2026-02-10T00:00:00Z') }, // 40 days ahead
            action
        });
        await scheduler.start();
        await vi.advanceTimersByTimeAsync(1000);
        expect(action).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(30 * 86_400_000);
        expect(action).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(10 * 86_400_000);
        expect(action).toHaveBeenCalledTimes(1);
        await scheduler.stop();
    });

    it('bug 6: a dependent task can\'t also run on its own at startup', async () => {
        const { scheduler, clock } = makeScheduler();
        expect(() => scheduler.add({ name: 'child', after: 'parent', runOnStart: true, action: () => 1 } as never)).toThrow(
            /"runOnStart" only applies/
        );
        const child = vi.fn();
        scheduler.add({ name: 'parent', schedule: { every: '1h' }, action: () => 1 }).add({ name: 'child', after: 'parent', action: child });
        await scheduler.start();
        await clock.flush();
        expect(child).not.toHaveBeenCalled();
    });

    it('bug 6b: dependency loops are rejected at start instead of running forever', async () => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'a', after: 'b', action: () => 1 }).add({ name: 'b', after: 'a', action: () => 1 });
        await expect(scheduler.start()).rejects.toMatchObject({ code: ErrorCode.DEPENDENCY_CYCLE });
    });

    it('bug 7: { hours: 10 } runs once at 10:00:00, not every second for an hour', async () => {
        const { scheduler, clock } = makeScheduler({ start: local(2023, 11, 20, 9) });
        const action = vi.fn();
        scheduler.add({ name: 'ten', schedule: { hours: 10 }, action });
        await scheduler.start();
        await clock.advanceTo(local(2023, 11, 20, 12));
        expect(action).toHaveBeenCalledTimes(1);
    });

    it('bug 8: throwing and returning an Error are both reported as failures', async () => {
        const { scheduler, clock } = makeScheduler();
        scheduler
            .add({ name: 'throws', schedule: { every: '1s' }, action: () => { throw new Error('a'); } })
            .add({ name: 'returns', schedule: { every: '1s' }, action: () => new Error('b') });
        await scheduler.start();
        await clock.advance('1s');
        expect(scheduler.get('throws')?.lastRun?.outcome).toBe('failure');
        expect(scheduler.get('returns')?.lastRun?.outcome).toBe('failure');
    });

    it('bug 9: schedulers are independent (no singleton, no global logger)', async () => {
        const first = makeScheduler();
        const second = makeScheduler();
        first.scheduler.add({ name: 'same-name', schedule: { every: '1s' }, action: ctx => ctx.log('from first') });
        second.scheduler.add({ name: 'same-name', schedule: { every: '1s' }, action: () => 1 });
        await first.scheduler.start();
        await second.scheduler.start();
        await first.clock.advance('1s');
        expect(first.logs.some(e => e.message === 'from first')).toBe(true);
        expect(second.logs.some(e => e.message === 'from first')).toBe(false);
        expect(second.scheduler.get('same-name')?.runCount).toBe(0);
    });
});

describe('regressions: persistence', () => {
    it('a task removed before start() keeps its stored state, as the start report says', async () => {
        const { store, saved } = mirroredStore();
        const hourly = { schedule: { every: '1h' }, action: () => 1 } as const;
        const first = makePersistent({ store });
        await first.scheduler.add({ name: 'x', ...hourly }).add({ name: 'y', ...hourly }).start();
        await first.scheduler.trigger('y');
        await first.scheduler.stop();

        const second = makePersistent({ store, clock: first.clock });
        second.scheduler.add({ name: 'x', ...hourly }).add({ name: 'y', ...hourly }).remove('y');
        await second.scheduler.start();
        expect(second.messages('info')).toContain("kept stored state of tasks that aren't added: y");
        await second.scheduler.trigger('x');
        await second.scheduler.stop();
        expect(saved.get('y')).toMatchObject({ runCount: 1 });

        const third = makePersistent({ store, clock: first.clock });
        await third.scheduler.add({ name: 'x', ...hourly }).add({ name: 'y', ...hourly }).start();
        expect(third.scheduler.get('y')?.runCount).toBe(1);
        third.scheduler.remove('y'); // while running, it goes
        await third.scheduler.stop();
        expect(saved.has('y')).toBe(false);
    });
});
