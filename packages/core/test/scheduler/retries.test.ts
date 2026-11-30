import { describe, expect, it, vi } from 'vitest';
import type { RunSkippedEvent } from '../../src/events/event-map.ts';
import type { ActionContext } from '../../src/task/types.ts';
import { local, wall } from '../helpers/local.ts';
import { makeScheduler } from '../helpers/scheduler.ts';

const fail = (message = 'nope') => {
    throw new Error(message);
};

describe('retries', () => {
    it('retry failures with exponential backoff, then run children once with the final result', async () => {
        const { scheduler, clock } = makeScheduler();
        const t0 = clock.now();
        const retrying = vi.fn();
        const child = vi.fn((ctx: ActionContext) => ctx.input);
        scheduler.on('run:retrying', retrying);
        scheduler
            .add({
                name: 'flaky',
                schedule: { hours: 12 },
                runOnStart: true,
                retry: { attempts: 3, delay: '10s' },
                action: ctx => (ctx.run.attempt < 3 ? fail(`attempt ${ctx.run.attempt}`) : 'ok')
            })
            .add({ name: 'child', after: 'flaky', action: child });
        await scheduler.start();
        await clock.flush();
        expect(scheduler.get('flaky')?.status).toBe('retrying');
        expect(retrying).toHaveBeenLastCalledWith({ task: 'flaky', runId: 'run-1', attempt: 2, at: new Date(t0 + 10_000) });

        await clock.advance('10s'); // attempt 2 fails; the next wait doubles to 20s
        expect(retrying).toHaveBeenLastCalledWith(expect.objectContaining({ attempt: 3, at: new Date(t0 + 30_000) }));
        await clock.advance('19s');
        expect(child).not.toHaveBeenCalled();
        await clock.advance('1s');

        expect(child).toHaveBeenCalledTimes(1);
        expect(child.mock.calls[0]![0].input).toBe('ok');
        const history = (await scheduler.history({ task: 'flaky' })).runs;
        expect(history.map(run => [run.attempt, run.trigger, run.outcome])).toEqual([
            [3, 'startup', 'success'],
            [2, 'startup', 'failure'],
            [1, 'startup', 'failure']
        ]);
        expect(history[0]?.scheduledFor).toBe(new Date(t0 + 30_000).toISOString());
        expect(scheduler.get('flaky')?.status).toBe('idle');
    });

    it('give up after the last attempt: children are skipped once and trigger() gets the last record', async () => {
        const { scheduler, clock } = makeScheduler();
        const child = vi.fn();
        const skipped: RunSkippedEvent[] = [];
        scheduler.on('run:skipped', event => skipped.push(event));
        scheduler
            .add({ name: 'broken', schedule: { hours: 12 }, retry: { attempts: 2, delay: '1s' }, action: () => fail() })
            .add({ name: 'child', after: 'broken', action: child });
        await scheduler.start();
        const result = scheduler.trigger('broken');
        await clock.advance('1s');
        expect(await result).toMatchObject({ task: 'broken', attempt: 2, trigger: 'manual', outcome: 'failure' });
        expect(child).not.toHaveBeenCalled();
        expect(skipped).toEqual([{ task: 'child', reason: 'parent-failed', trigger: 'dependency', parentRunIds: ['run-2'] }]);
        await clock.advance('1m');
        expect((await scheduler.history({ task: 'broken' })).runs).toHaveLength(2);
    });

    it('retry timeouts but not cancellations', async () => {
        const { scheduler, clock } = makeScheduler();
        const started: string[] = [];
        scheduler.on('run:started', run => started.push(run.id));
        scheduler.add({
            name: 'slow',
            schedule: { hours: 12 },
            timeout: '5s',
            retry: { attempts: 3, delay: '1s', backoff: 'fixed' },
            action: () => new Promise(() => {})
        });
        await scheduler.start();
        const result = scheduler.trigger('slow');
        await clock.advance('5s'); // attempt 1 times out
        await clock.advance('1s'); // attempt 2 starts
        expect(started).toHaveLength(2);
        expect(scheduler.cancel(started[1]!)).toBe(true);
        await clock.flush();
        expect(await result).toMatchObject({ attempt: 2, outcome: 'cancelled', error: { message: 'the run was cancelled by request' } });
        await clock.advance('1m');
        expect(started).toHaveLength(2);
    });

    it('an `every` schedule counts from the end of the final attempt', async () => {
        const { scheduler, clock } = makeScheduler();
        const t0 = clock.now();
        const startedAt: number[] = [];
        scheduler.add({
            name: 'tick',
            schedule: { every: '1m' },
            retry: { attempts: 2, delay: '10s' },
            action: ctx => {
                startedAt.push(clock.now() - t0);
                if (ctx.run.attempt === 1 && startedAt.length === 1) fail();
            }
        });
        await scheduler.start();
        await clock.advance('130s');
        expect(startedAt).toEqual([60_000, 70_000, 130_000]);
    });

    it('a cron tick during the wait for a retry meets the overlap rule', async () => {
        const { scheduler, clock } = makeScheduler({ start: local(2023, 11, 20, 10) });
        const runs: string[] = [];
        const skipped: RunSkippedEvent[] = [];
        scheduler.on('run:skipped', event => skipped.push(event));
        scheduler.add({
            name: 'minutely',
            schedule: { minutes: '*' },
            retry: { attempts: 2, delay: '90s' },
            action: ctx => {
                runs.push(`${wall(clock.now())} #${ctx.run.attempt}`);
                if (runs.length === 1) fail();
            }
        });
        await scheduler.start();
        await clock.advanceTo(local(2023, 11, 20, 10, 3));
        expect(runs).toEqual(['2023-11-20 10:01:00 #1', '2023-11-20 10:02:30 #2', '2023-11-20 10:03:00 #1']);
        expect(skipped).toEqual([{ task: 'minutely', reason: 'overlap', trigger: 'schedule' }]);
    });

    it('pausing drops a pending retry and ends the sequence with the failed attempt', async () => {
        const { scheduler, clock } = makeScheduler();
        const action = vi.fn(() => fail());
        scheduler.add({ name: 'job', schedule: { hours: 12 }, retry: { attempts: 5, delay: '10s' }, action });
        await scheduler.start();
        const result = scheduler.trigger('job');
        await clock.flush();
        expect(scheduler.get('job')?.status).toBe('retrying');
        scheduler.pause('job');
        expect(await result).toMatchObject({ attempt: 1, outcome: 'failure' });
        await clock.advance('5m');
        expect(action).toHaveBeenCalledTimes(1);
        expect(scheduler.get('job')?.status).toBe('paused');
    });

    it('stop() drops pending retries', async () => {
        const { scheduler, clock } = makeScheduler();
        const action = vi.fn(() => fail());
        scheduler.add({ name: 'job', schedule: { hours: 12 }, retry: { attempts: 5, delay: '10s' }, action });
        await scheduler.start();
        const result = scheduler.trigger('job');
        await clock.flush();
        await scheduler.stop();
        expect(await result).toMatchObject({ attempt: 1, outcome: 'failure' });
        expect(clock.pendingTimers()).toBe(0);
        await clock.advance('5m');
        expect(action).toHaveBeenCalledTimes(1);
    });
});
