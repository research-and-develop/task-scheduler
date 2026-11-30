import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import type { RunSkippedEvent } from '../../src/events/event-map.ts';
import type { ActionContext } from '../../src/task/types.ts';
import { local, wall } from '../helpers/local.ts';
import { deferred, makeScheduler } from '../helpers/scheduler.ts';

describe('trigger', () => {
    it('runs a task now and resolves with its record', async () => {
        const { scheduler, clock } = makeScheduler();
        scheduler.add({ name: 'job', schedule: { hours: 12 }, action: () => 42 });
        await scheduler.start();
        const record = await scheduler.trigger('job');
        expect(record).toMatchObject({ task: 'job', trigger: 'manual', attempt: 1, outcome: 'success' });
        expect(record?.scheduledFor).toBe(new Date(clock.now()).toISOString());
        // The schedule is untouched
        expect(wall(scheduler.get('job')!.nextRunAt!.getTime())).toBe('2023-11-20 12:00:00');
    });

    it('resolves (not rejects) with a failed record', async () => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'job', schedule: { hours: 12 }, action: () => new Error('boom') });
        await scheduler.start();
        expect(await scheduler.trigger('job')).toMatchObject({ outcome: 'failure', error: { message: 'boom' } });
    });

    it('starts children, and runs a dependent task on its own with no input', async () => {
        const { scheduler, clock } = makeScheduler();
        const child = vi.fn((ctx: ActionContext) => ctx.input);
        scheduler.add({ name: 'parent', schedule: { hours: 12 }, action: () => 'P' }).add({ name: 'child', after: 'parent', action: child });
        await scheduler.start();
        await scheduler.trigger('parent');
        await clock.flush();
        expect(child.mock.calls.map(([ctx]) => [ctx.run.trigger, ctx.input])).toEqual([['dependency', 'P']]);
        await scheduler.trigger('child');
        expect(child.mock.calls.at(-1)?.[0]).toMatchObject({ input: undefined, chain: [], run: { trigger: 'manual' } });
    });

    it('resolves with null when the task is busy and overlap is skip', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        scheduler.add({ name: 'job', schedule: { hours: 12 }, action: () => gate.promise });
        await scheduler.start();
        const first = scheduler.trigger('job');
        expect(await scheduler.trigger('job')).toBeNull();
        gate.resolve();
        await clock.flush();
        expect(await first).toMatchObject({ outcome: 'success' });
    });

    it('rejects for unknown tasks, before start, after stop and for disabled tasks', async () => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'job', schedule: { hours: 12 }, action: () => 1 });
        await expect(scheduler.trigger('job')).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, message: /call start\(\)/ });
        await scheduler.start();
        await expect(scheduler.trigger('nope')).rejects.toMatchObject({ code: ErrorCode.UNKNOWN_TASK, message: /no task named "nope"/ });
        await scheduler.stop();
        await expect(scheduler.trigger('job')).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    });

    it('refuses a disabled task', async () => {
        // 2100 is not a leap year, so from March 2097 the next February 29 (2104) is past the 5-year horizon.
        const { scheduler, errors } = makeScheduler({ start: local(2097, 3, 1) });
        scheduler.add({ name: 'leap', schedule: { daysOfMonth: 29, months: 'Feb' }, action: () => 1 });
        await scheduler.start();
        expect(scheduler.get('leap')?.status).toBe('disabled');
        expect(errors).toEqual([expect.objectContaining({ code: ErrorCode.NO_NEXT_RUN, task: 'leap' })]);
        await expect(scheduler.trigger('leap')).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, message: /is disabled/ });
    });
});

describe('pause and resume', () => {
    it('stop scheduled runs until resumed; missed runs are not made up', async () => {
        const { scheduler, clock } = makeScheduler({ start: local(2023, 11, 20, 10) });
        const events: string[] = [];
        const runs: string[] = [];
        scheduler.on('task:paused', ({ task }) => events.push(`paused ${task}`));
        scheduler.on('task:resumed', ({ task }) => events.push(`resumed ${task}`));
        scheduler.add({ name: 'hourly', schedule: { minutes: 0 }, action: () => void runs.push(wall(clock.now())!) });
        await scheduler.start();
        await clock.advanceTo(local(2023, 11, 20, 11, 30));
        scheduler.pause('hourly');
        scheduler.pause('hourly'); // idempotent
        expect(scheduler.get('hourly')).toMatchObject({ status: 'paused' });
        expect(scheduler.get('hourly')).not.toHaveProperty('nextRunAt');
        await clock.advanceTo(local(2023, 11, 20, 14, 30));
        scheduler.resume('hourly');
        await clock.advanceTo(local(2023, 11, 20, 15, 30));
        expect(runs).toEqual(['2023-11-20 11:00:00', '2023-11-20 15:00:00']);
        expect(events).toEqual(['paused hourly', 'resumed hourly']);
    });

    it('a paused child skips its dependency runs, but can still be triggered', async () => {
        const { scheduler, clock } = makeScheduler();
        const child = vi.fn();
        const skipped: RunSkippedEvent[] = [];
        scheduler.on('run:skipped', event => skipped.push(event));
        scheduler.add({ name: 'parent', schedule: { hours: 12 }, action: () => 1 }).add({ name: 'child', after: 'parent', action: child });
        await scheduler.start();
        scheduler.pause('child');
        await scheduler.trigger('parent');
        await clock.flush();
        expect(child).not.toHaveBeenCalled();
        expect(skipped).toEqual([{ task: 'child', reason: 'paused', trigger: 'dependency', parentRunIds: ['run-1'] }]);
        expect(await scheduler.trigger('child')).toMatchObject({ outcome: 'success' });
    });

    it('a task paused before start() does not run on start, and resumes normally', async () => {
        const { scheduler, clock } = makeScheduler();
        const action = vi.fn();
        scheduler.add({ name: 'boot', schedule: { every: '1m' }, runOnStart: true, action });
        scheduler.pause('boot');
        await scheduler.start();
        await clock.advance('5m');
        expect(action).not.toHaveBeenCalled();
        scheduler.resume('boot');
        await clock.advance('1m');
        expect(action).toHaveBeenCalledTimes(1);
    });

    it('drops queued runs with a skip event; a run in progress finishes', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        const skipped: RunSkippedEvent[] = [];
        scheduler.on('run:skipped', event => skipped.push(event));
        scheduler.add({ name: 'job', schedule: { hours: 12 }, overlap: 'queue', action: () => gate.promise });
        await scheduler.start();
        const running = scheduler.trigger('job');
        const queued = scheduler.trigger('job');
        scheduler.pause('job');
        expect(await queued).toBeNull();
        expect(skipped).toEqual([{ task: 'job', reason: 'paused', trigger: 'manual' }]);
        gate.resolve();
        await clock.flush();
        expect(await running).toMatchObject({ outcome: 'success' });
    });

    it('works on whole groups and reports which tasks changed', async () => {
        const { scheduler } = makeScheduler();
        scheduler
            .add({ name: 'a', group: 'rates', schedule: { hours: 12 }, action: () => 1 })
            .add({ name: 'b', group: 'rates', schedule: { hours: 12 }, action: () => 1 })
            .add({ name: 'c', group: 'other', schedule: { hours: 12 }, action: () => 1 });
        await scheduler.start();
        scheduler.pause('b');
        expect(scheduler.pauseGroup('rates')).toEqual(['a']);
        expect(scheduler.list().map(task => task.status)).toEqual(['paused', 'paused', 'idle']);
        expect(scheduler.resumeGroup('rates')).toEqual(['a', 'b']);
        expect(scheduler.resumeGroup('nobody')).toEqual([]);
    });

    it('throw UNKNOWN_TASK for unknown names', () => {
        const { scheduler } = makeScheduler();
        expect(() => scheduler.pause('ghost')).toThrow(expect.objectContaining({ code: ErrorCode.UNKNOWN_TASK }));
        expect(() => scheduler.resume('ghost')).toThrow(expect.objectContaining({ code: ErrorCode.UNKNOWN_TASK }));
    });
});

describe('remove', () => {
    it('disarms the task and drops it from the list; a run in progress finishes and is recorded', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        const removed = vi.fn();
        scheduler.on('task:removed', removed);
        scheduler.add({ name: 'job', schedule: { minutes: '*' }, action: () => gate.promise });
        await scheduler.start();
        const running = scheduler.trigger('job');
        scheduler.remove('job');
        expect(scheduler.get('job')).toBeUndefined();
        expect(removed).toHaveBeenCalledWith({ task: 'job' });
        expect(clock.pendingTimers()).toBe(0);
        gate.resolve();
        await clock.flush();
        expect(await running).toMatchObject({ outcome: 'success' });
        expect((await scheduler.history({ task: 'job' })).runs).toHaveLength(1);
        // The name is free again
        scheduler.add({ name: 'job', schedule: { minutes: '*' }, action: () => 1 });
        expect(scheduler.get('job')?.runCount).toBe(0);
    });

    it('refuses while other tasks run after it', async () => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'parent', schedule: { hours: 12 }, action: () => 1 }).add({ name: 'child', after: ['parent'], action: () => 1 });
        expect(() => scheduler.remove('parent')).toThrow(expect.objectContaining({ code: ErrorCode.HAS_DEPENDENTS }));
        expect(() => scheduler.remove('parent')).toThrow(/while "child" run after it/);
        scheduler.remove('child');
        scheduler.remove('parent');
        expect(scheduler.list()).toEqual([]);
        expect(() => scheduler.remove('parent')).toThrow(expect.objectContaining({ code: ErrorCode.UNKNOWN_TASK }));
    });
});

describe('cancel', () => {
    it('aborts a run in progress, which ends as cancelled', async () => {
        const { scheduler, clock } = makeScheduler();
        let signal: AbortSignal | undefined;
        scheduler.add({
            name: 'job',
            schedule: { hours: 12 },
            action: ctx => {
                signal = ctx.signal;
                return new Promise(() => {});
            }
        });
        await scheduler.start();
        const result = scheduler.trigger('job');
        await clock.flush();
        expect(scheduler.cancel('run-1')).toBe(true);
        expect(signal?.aborted).toBe(true);
        expect(await result).toMatchObject({ outcome: 'cancelled', error: { code: ErrorCode.CANCELLED } });
        expect(scheduler.cancel('run-1')).toBe(false);
        expect(scheduler.cancel('never-existed')).toBe(false);
    });
});
