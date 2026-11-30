import { describe, expect, it } from 'vitest';
import { TaskFailure } from '../../src/errors.ts';
import { deferred, makeScheduler } from '../helpers/scheduler.ts';

const fail = () => {
    throw new Error('down');
};

describe('retryable: false', () => {
    it('a TaskFailure with retryable false ends the sequence at once, even with retries left', async () => {
        const { scheduler } = makeScheduler();
        let attempts = 0;
        scheduler.add({
            name: 'fetch',
            schedule: { every: '1h' },
            retry: { attempts: 5, delay: '1s' },
            action: () => {
                attempts++;
                throw new TaskFailure('404: the record is gone', { retryable: false });
            }
        });
        await scheduler.start();
        const record = await scheduler.trigger('fetch');
        expect(attempts).toBe(1);
        expect(record).toMatchObject({ outcome: 'failure', attempt: 1, error: { retryable: false } });
    });

    it('any returned error with retryable false is not retried either; other failures still are', async () => {
        const { scheduler, clock } = makeScheduler();
        let attempts = 0;
        scheduler.add({
            name: 'fetch',
            schedule: { every: '1h' },
            retry: { attempts: 3, delay: '1s' },
            action: () => (++attempts === 1 ? new Error('flaky') : Object.assign(new Error('bad request'), { retryable: false }))
        });
        await scheduler.start();
        const result = scheduler.trigger('fetch');
        await clock.advance('5s');
        expect(await result).toMatchObject({ attempt: 2, error: { message: 'bad request', retryable: false } });
        expect(attempts).toBe(2);
    });
});

describe('pauseAfterFailures', () => {
    async function setup(limit: number, options: { retry?: { attempts: number; delay: string } } = {}) {
        const { scheduler, clock } = makeScheduler();
        const paused: string[] = [];
        let succeed = false;
        scheduler.add({
            name: 'sync',
            schedule: { every: '1d' },
            overlap: 'allow',
            pauseAfterFailures: limit,
            ...options,
            action: () => (succeed ? 'ok' : fail())
        });
        scheduler.on('task:paused', event => paused.push(event.reason));
        await scheduler.start();
        const run = async (ok = false) => {
            succeed = ok;
            const record = await scheduler.trigger('sync');
            await clock.flush();
            return record;
        };
        return { scheduler, clock, paused, run };
    }

    it('pauses with reason failures after N failed sequences in a row; a success resets the count', async () => {
        const { scheduler, paused, run } = await setup(3);
        await run();
        await run();
        await run(true);
        await run();
        await run();
        expect(paused).toEqual([]);
        await run();
        expect(paused).toEqual(['failures']);
        expect(scheduler.get('sync')?.status).toBe('paused');
    });

    it('counts sequences, not attempts: retries happen first', async () => {
        const { clock, paused, scheduler } = await setup(2, { retry: { attempts: 3, delay: '1s' } });
        const first = scheduler.trigger('sync');
        await clock.advance('10s');
        expect(await first).toMatchObject({ attempt: 3 });
        expect(paused).toEqual([]);
        void scheduler.trigger('sync');
        await clock.advance('10s');
        expect(paused).toEqual(['failures']);
    });

    it('runs in order: children and the caller first, then the pause, and an every task announces no next run', async () => {
        const { scheduler } = makeScheduler();
        const order: string[] = [];
        scheduler
            .add({ name: 'job', schedule: { every: '1h' }, pauseAfterFailures: 1, action: fail })
            .add({ name: 'alert', after: 'job', when: 'failed', action: () => undefined });
        await scheduler.start();
        scheduler.on('run:started', run => order.push(`started ${run.task}`));
        scheduler.on('task:paused', event => order.push(`paused ${event.task}`));
        scheduler.on('task:scheduled', event => order.push(`scheduled ${event.task}`));
        const record = await scheduler.trigger('job');
        order.push('trigger resolved');
        expect(record?.outcome).toBe('failure');
        expect(order).toEqual(['started job', 'started alert', 'paused job', 'trigger resolved']);
    });

    it('auto-pause while another allow sequence is retrying abandons that retry quietly, uncounted', async () => {
        const { scheduler, clock } = makeScheduler();
        const paused: string[] = [];
        const retrying: number[] = [];
        let calls = 0;
        scheduler.add({
            name: 'job',
            schedule: { every: '1d' },
            overlap: 'allow',
            retry: { attempts: 2, delay: '1m' },
            pauseAfterFailures: 1,
            action: () => {
                calls++;
                throw calls === 1 ? new Error('flaky') : new TaskFailure('fatal', { retryable: false });
            }
        });
        scheduler.on('task:paused', event => paused.push(event.reason));
        scheduler.on('run:retrying', event => retrying.push(event.attempt));
        await scheduler.start();
        const retried = scheduler.trigger('job'); // fails, retry pending
        await clock.flush();
        const fatal = await scheduler.trigger('job'); // fails for good: counted, pauses
        expect(fatal?.error?.message).toBe('fatal');
        expect(await retried).toMatchObject({ attempt: 1, error: { message: 'flaky' } });
        await clock.advance('1h');
        expect(paused).toEqual(['failures']);
        expect(retrying).toEqual([2]);
        expect(calls).toBe(2);
    });

    it('a sequence abandoned by pause() is not counted', async () => {
        const { scheduler, clock, paused } = await setup(3, { retry: { attempts: 2, delay: '1m' } });
        void scheduler.trigger('sync');
        await clock.advance('5m'); // 1 counted failure
        void scheduler.trigger('sync');
        await clock.flush(); // retry pending
        scheduler.pause('sync');
        scheduler.resume('sync');
        void scheduler.trigger('sync');
        await clock.advance('5m'); // 2 counted failures, not 3
        expect(paused).toEqual(['user']);
    });

    it('a run cancelled by cancel(runId) counts; one cancelled by stop() does not', async () => {
        const cancelled = makeScheduler();
        const reasons: string[] = [];
        cancelled.scheduler.add({ name: 'hang', schedule: { every: '1d' }, pauseAfterFailures: 1, action: () => new Promise(() => {}) });
        cancelled.scheduler.on('task:paused', event => reasons.push(event.reason));
        cancelled.scheduler.on('run:started', run => cancelled.scheduler.cancel(run.id));
        await cancelled.scheduler.start();
        expect(await cancelled.scheduler.trigger('hang')).toMatchObject({ outcome: 'cancelled' });
        expect(reasons).toEqual(['failures']);

        const stopped = makeScheduler();
        const stopReasons: string[] = [];
        stopped.scheduler.add({ name: 'hang', schedule: { every: '1d' }, pauseAfterFailures: 1, action: () => new Promise(() => {}) });
        stopped.scheduler.on('task:paused', event => stopReasons.push(event.reason));
        await stopped.scheduler.start();
        const result = stopped.scheduler.trigger('hang');
        await stopped.clock.flush();
        const stopping = stopped.scheduler.stop({ gracePeriod: 0 });
        await stopped.clock.flush(); // the grace timer fires on the fake clock
        await stopping;
        expect(await result).toMatchObject({ outcome: 'cancelled' });
        expect(stopReasons).toEqual([]);
    });

    it('resume() after a failures pause starts the count again', async () => {
        const { scheduler, paused, run } = await setup(2);
        await run();
        await run();
        expect(paused).toEqual(['failures']);
        scheduler.resume('sync');
        await run();
        expect(paused).toEqual(['failures']);
        await run();
        expect(paused).toEqual(['failures', 'failures']);
    });

    it('resume() after a user pause keeps the count, so a streak survives pausing by hand', async () => {
        const { scheduler, paused, run } = await setup(2);
        await run();
        scheduler.pause('sync');
        scheduler.resume('sync');
        await run();
        expect(paused).toEqual(['user', 'failures']);
    });

    it('pause() on a task that paused itself keeps reason failures, and pauseGroup skips it', async () => {
        const { scheduler } = makeScheduler();
        const paused: string[] = [];
        scheduler.add({ name: 'job', group: 'g', schedule: { every: '1d' }, pauseAfterFailures: 1, action: fail });
        scheduler.on('task:paused', event => paused.push(event.reason));
        await scheduler.start();
        await scheduler.trigger('job');
        scheduler.pause('job');
        expect(scheduler.pauseGroup('g')).toEqual([]);
        expect(paused).toEqual(['failures']);
        // Still a failures pause: resuming resets the count, so one more failure pauses again.
        scheduler.resume('job');
        await scheduler.trigger('job');
        expect(paused).toEqual(['failures', 'failures']);
    });

    it('while auto-paused the count is frozen: a manual success does not reset it', async () => {
        const { scheduler, paused, run } = await setup(2);
        await run();
        await run();
        await run(true); // manual runs still run while paused
        scheduler.pause('sync'); // no-op: already paused for failures
        scheduler.resume('sync'); // failures pause: count back to 0
        await run();
        expect(paused).toEqual(['failures']);
    });

    it('a sequence that finishes after a user pause neither resets nor raises the count', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        const paused: string[] = [];
        let first = true;
        scheduler.add({
            name: 'job',
            schedule: { every: '1d' },
            overlap: 'allow',
            pauseAfterFailures: 2,
            action: async () => {
                if (first) {
                    first = false;
                    await gate.promise;
                }
                fail();
            }
        });
        scheduler.on('task:paused', event => paused.push(event.reason));
        await scheduler.start();
        const late = scheduler.trigger('job'); // waits on the gate
        await clock.flush();
        scheduler.pause('job');
        gate.resolve();
        expect(await late).toMatchObject({ outcome: 'failure' }); // finished while paused: not counted
        scheduler.resume('job');
        await scheduler.trigger('job'); // the first counted failure, below the limit of 2
        expect(paused).toEqual(['user']);
    });
});
