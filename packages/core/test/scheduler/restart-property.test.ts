import { describe, expect, it } from 'vitest';
import type { RunRecord } from '../../src/run/types.ts';
import { createFakeClock, createMemoryStateStore, seededRandom, simulateCrash } from '../../src/testing.ts';
import type { TaskDefinition } from '../../src/task/types.ts';
import { local } from '../helpers/local.ts';
import { startPersistent } from '../helpers/persistence.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Tasks whose actions succeed, fail or hang at random (a hung run is cut short by the next stop or crash). */
function tasks(random: () => number): TaskDefinition[] {
    const action = () => {
        const roll = random();
        return roll < 0.1 ? new Promise(() => {}) : roll < 0.3 ? new Error('flaky') : 1;
    };
    return [
        { name: 'hourly', schedule: { minutes: 0, times: 20 }, catchUp: 'once', action },
        { name: 'every', schedule: { every: '45m' }, catchUp: 'once', catchUpWithin: '2h', retry: { attempts: 2, delay: '5m' }, action },
        { name: 'window', schedule: { between: '13:00-15:00' }, action }
    ];
}

describe('restarts: properties', () => {
    it.each([1, 2, 3, 4, 5])('seed %i: times holds, nothing is made up twice, catch-up runs are never in the future', async seed => {
        const random = seededRandom(seed);
        const store = createMemoryStateStore();
        const clock = createFakeClock(local(2023, 11, 20, 10));
        const started: RunRecord[] = [];
        for (let session = 0; session < 15; session++) {
            const run = await startPersistent({ store, clock }, tasks(random));
            const startedAt = clock.now();
            await clock.advance(Math.floor(random() * 5 * HOUR));
            expect(run.errors, `session ${session}`).toEqual([]);
            for (const record of run.started.filter(record => record.trigger === 'catch-up' && record.attempt === 1)) {
                expect(Date.parse(record.scheduledFor), `session ${session}: ${record.task}`).toBeLessThanOrEqual(startedAt);
            }
            started.push(...run.started);
            if (random() < 0.5) {
                await simulateCrash(run.scheduler);
            } else {
                const stopping = run.scheduler.stop({ gracePeriod: '1s' });
                await clock.advance(1000);
                await stopping;
            }
            await clock.advance(MINUTE + Math.floor(random() * 10 * HOUR));
        }

        const hourly = started.filter(record => record.task === 'hourly' && record.attempt === 1);
        expect(new Set(hourly.map(record => record.scheduledFor)).size).toBeLessThanOrEqual(20);
        const catchUps = started.filter(record => record.trigger === 'catch-up' && record.attempt === 1);
        const keys = catchUps.map(record => `${record.task}@${record.scheduledFor}`);
        expect(new Set(keys).size).toBe(keys.length);
        expect(catchUps.length).toBeGreaterThan(0);
        const windowDays = started.filter(record => record.task === 'window').map(record => record.scheduledFor.slice(0, 10));
        expect(new Set(windowDays).size).toBe(windowDays.length);
    });
});
