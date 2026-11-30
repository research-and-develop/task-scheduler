import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import type { RunRecord } from '../../src/run/types.ts';
import { makeScheduler } from '../helpers/scheduler.ts';
import { local } from '../helpers/local.ts';

const fail = () => {
    throw new Error('x');
};

describe('history()', () => {
    it('pages newest first: next continues with older runs and is absent on the last page', async () => {
        const { scheduler } = makeScheduler();
        scheduler.add({ name: 'job', schedule: { every: '1d' }, action: () => 1 });
        await scheduler.start();
        const records: RunRecord[] = [];
        for (let i = 0; i < 5; i++) records.push((await scheduler.trigger('job'))!);
        const first = await scheduler.history({ limit: 2 });
        const second = await scheduler.history({ limit: 2, cursor: first.next! });
        const third = await scheduler.history({ limit: 2, cursor: second.next! });
        expect([...first.runs, ...second.runs, ...third.runs]).toEqual(records.reverse());
        expect(third.next).toBeUndefined();
        expect('next' in third).toBe(false);
    });

    it('filters by several tasks, trigger, and start time', async () => {
        const { scheduler, clock } = makeScheduler();
        scheduler
            .add({ name: 'a', schedule: { hours: 11 }, action: () => 1 })
            .add({ name: 'b', schedule: { every: '1d' }, action: () => 1 })
            .add({ name: 'c', schedule: { every: '1d' }, action: () => 1 });
        await scheduler.start();
        await scheduler.trigger('b'); // 10:00, manual
        await clock.advance('1h'); // a at 11:00, scheduled
        await scheduler.trigger('c'); // 11:00, manual
        const tasks = async (query: Parameters<typeof scheduler.history>[0]) =>
            (await scheduler.history(query)).runs.map(run => run.task);
        expect(await tasks({ task: ['a', 'b'] })).toEqual(['a', 'b']);
        expect(await tasks({ trigger: 'manual' })).toEqual(['c', 'b']);
        expect(await tasks({ since: new Date(local(2023, 11, 20, 11)) })).toEqual(['c', 'a']);
        expect(await tasks({ before: new Date(local(2023, 11, 20, 11)) })).toEqual(['b']);
        expect(await tasks({ task: [] })).toEqual([]);
    });

    it('rejects a bad query, or a cursor the store did not make, with INVALID_ARGUMENT', async () => {
        const { scheduler } = makeScheduler();
        await expect(scheduler.history({ limit: 0 })).rejects.toMatchObject({ code: ErrorCode.INVALID_ARGUMENT });
        await expect(scheduler.history({ cursor: 'page-2' })).rejects.toMatchObject({ code: ErrorCode.INVALID_ARGUMENT });
    });
});

describe('the task snapshot', () => {
    it('shows the settings: overlap, retry in ms, timeoutMs, pauseAfterFailures', () => {
        const { scheduler } = makeScheduler();
        scheduler
            .add({ name: 'full', schedule: { every: '1h' }, overlap: 'queue', retry: { attempts: 3, delay: '10s' }, timeout: '30s', pauseAfterFailures: 5, action: () => 1 })
            .add({ name: 'bare', schedule: { every: '1h' }, action: () => 1 });
        expect(scheduler.get('full')).toMatchObject({
            overlap: 'queue',
            retry: { attempts: 3, delayMs: 10_000, backoff: 'exponential', maxDelayMs: 3_600_000, jitter: false },
            timeoutMs: 30_000,
            pauseAfterFailures: 5,
            consecutiveFailures: 0
        });
        const bare = scheduler.get('bare')!;
        expect(bare.overlap).toBe('skip');
        for (const key of ['retry', 'timeoutMs', 'pauseAfterFailures', 'pause', 'lastSuccess', 'lastFailure']) {
            expect(key in bare).toBe(false);
        }
        expect(Object.isFrozen(scheduler.get('full')?.retry)).toBe(true);
    });

    it('shows the failure streak, and why and since when a task is paused', async () => {
        const { scheduler, clock } = makeScheduler();
        scheduler.add({ name: 'job', schedule: { every: '1d' }, pauseAfterFailures: 2, action: fail });
        await scheduler.start();
        await scheduler.trigger('job');
        expect(scheduler.get('job')?.consecutiveFailures).toBe(1);
        await clock.advance('5m');
        await scheduler.trigger('job');
        expect(scheduler.get('job')).toMatchObject({ consecutiveFailures: 2, pause: { reason: 'failures', at: new Date(local(2023, 11, 20, 10, 5)) } });
        scheduler.resume('job');
        expect(scheduler.get('job')?.pause).toBeUndefined();
        scheduler.pause('job');
        expect(scheduler.get('job')?.pause?.reason).toBe('user');
    });

    it('lastSuccess and lastFailure are the final attempts of completed sequences; lastRun is per attempt', async () => {
        const { scheduler, clock } = makeScheduler();
        let attempts = 0;
        scheduler.add({
            name: 'job',
            schedule: { every: '1d' },
            retry: { attempts: 2, delay: '1m' },
            action: () => (++attempts % 2 === 1 ? fail() : 'ok')
        });
        await scheduler.start();
        const result = scheduler.trigger('job');
        await clock.flush();
        const firstAttempt = scheduler.get('job')?.lastRun;
        expect(firstAttempt?.outcome).toBe('failure');
        expect(scheduler.get('job')?.lastFailure).toBeUndefined(); // the sequence goes on
        await clock.advance('1m');
        const success = await result;
        expect(scheduler.get('job')).toMatchObject({ lastRun: success, lastSuccess: success });
        expect(scheduler.get('job')?.lastFailure).toBeUndefined();
    });

    it('a sequence given up by pause() does not set lastFailure', async () => {
        const { scheduler, clock } = makeScheduler();
        scheduler.add({ name: 'job', schedule: { every: '1d' }, retry: { attempts: 3, delay: '1h' }, action: fail });
        await scheduler.start();
        const result = scheduler.trigger('job');
        await clock.flush();
        scheduler.pause('job');
        expect(await result).toMatchObject({ outcome: 'failure' });
        expect(scheduler.get('job')?.lastFailure).toBeUndefined();
        expect(scheduler.get('job')?.lastRun).toMatchObject({ outcome: 'failure' });
    });
});
