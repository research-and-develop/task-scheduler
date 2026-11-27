import { describe, expect, it } from 'vitest';
import type { RunSkippedEvent } from '../../src/events/event-map.ts';
import { MAX_QUEUED_RUNS } from '../../src/scheduler/dispatcher.ts';
import type { OverlapPolicy } from '../../src/task/types.ts';
import { local, wall } from '../helpers/local.ts';
import { deferred, makeScheduler } from '../helpers/scheduler.ts';

/** A minutely task whose first run lasts until `release` (started at 10:01:00); other runs are instant. */
async function slowFirstRun(overlap?: OverlapPolicy) {
    const made = makeScheduler({ start: local(2023, 11, 20, 10) });
    const { scheduler, clock } = made;
    const release = deferred();
    const starts: string[] = [];
    const skipped: RunSkippedEvent[] = [];
    let running = 0;
    let maxRunning = 0;
    scheduler.on('run:skipped', event => skipped.push(event));
    scheduler.add({
        name: 'job',
        schedule: { minutes: '*' },
        ...(overlap === undefined ? {} : { overlap }),
        action: async ctx => {
            starts.push(`${wall(clock.now())} due ${wall(ctx.run.scheduledFor.getTime())}`);
            maxRunning = Math.max(maxRunning, ++running);
            if (starts.length === 1) await release.promise;
            running--;
        }
    });
    await scheduler.start();
    await clock.advanceTo(local(2023, 11, 20, 10, 2, 30)); // first run still going at the 10:02 tick
    release.resolve();
    await clock.flush();
    await clock.advanceTo(local(2023, 11, 20, 10, 3));
    return { ...made, starts, skipped, maxRunning: () => maxRunning };
}

describe('overlap', () => {
    it('skip (default): a tick during a run is dropped and reported; the schedule is not shifted', async () => {
        const { starts, skipped } = await slowFirstRun();
        expect(starts).toEqual(['2023-11-20 10:01:00 due 2023-11-20 10:01:00', '2023-11-20 10:03:00 due 2023-11-20 10:03:00']);
        expect(skipped).toEqual([{ task: 'job', reason: 'overlap', trigger: 'schedule' }]);
    });

    it('queue: a tick during a run starts as soon as the run finishes', async () => {
        const { starts, skipped } = await slowFirstRun('queue');
        expect(starts).toEqual([
            '2023-11-20 10:01:00 due 2023-11-20 10:01:00',
            '2023-11-20 10:02:30 due 2023-11-20 10:02:00',
            '2023-11-20 10:03:00 due 2023-11-20 10:03:00'
        ]);
        expect(skipped).toEqual([]);
    });

    it('allow: a tick during a run starts alongside it', async () => {
        const { starts, maxRunning } = await slowFirstRun('allow');
        expect(starts).toEqual([
            '2023-11-20 10:01:00 due 2023-11-20 10:01:00',
            '2023-11-20 10:02:00 due 2023-11-20 10:02:00',
            '2023-11-20 10:03:00 due 2023-11-20 10:03:00'
        ]);
        expect(maxRunning()).toBe(2);
    });

    it(`queue holds at most ${MAX_QUEUED_RUNS} runs and skips the rest`, async () => {
        const { scheduler, clock } = makeScheduler();
        const release = deferred();
        const skipped: RunSkippedEvent[] = [];
        let runs = 0;
        scheduler.on('run:skipped', event => skipped.push(event));
        scheduler.add({
            name: 'job',
            schedule: { hours: 12 },
            overlap: 'queue',
            action: async () => {
                if (++runs === 1) await release.promise;
            }
        });
        await scheduler.start();
        const first = scheduler.trigger('job');
        const queued = Array.from({ length: MAX_QUEUED_RUNS + 1 }, () => scheduler.trigger('job'));
        expect(skipped).toEqual([{ task: 'job', reason: 'queue-full', trigger: 'manual' }]);
        expect(await queued.at(-1)).toBeNull();
        release.resolve();
        await clock.flush();
        expect(await first).toMatchObject({ outcome: 'success' });
        expect((await Promise.all(queued.slice(0, -1))).every(record => record?.outcome === 'success')).toBe(true);
        expect(runs).toBe(MAX_QUEUED_RUNS + 1);
    });

    it('applies to dependency runs too: queue lets every parent success through', async () => {
        const { scheduler, clock } = makeScheduler();
        const release = deferred();
        const inputs: unknown[] = [];
        scheduler
            .add({ name: 'parent', schedule: { hours: 12 }, action: ctx => ctx.run.id })
            .add({
                name: 'child',
                after: 'parent',
                overlap: 'queue',
                action: async ctx => {
                    inputs.push(ctx.input);
                    if (inputs.length === 1) await release.promise;
                }
            });
        await scheduler.start();
        await scheduler.trigger('parent');
        await scheduler.trigger('parent');
        expect(inputs).toEqual(['run-1']);
        release.resolve();
        await clock.flush();
        expect(inputs).toEqual(['run-1', 'run-3']);
    });
});
