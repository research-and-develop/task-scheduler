import { describe, expect, it } from 'vitest';
import { makeScheduler } from '../helpers/scheduler.ts';

describe('timeouts', () => {
    it('a run over its timeout ends as "timeout", aborts its signal, and the task carries on', async () => {
        const { scheduler, clock } = makeScheduler();
        const signals: AbortSignal[] = [];
        scheduler.add({
            name: 'slow',
            schedule: { every: '1m' },
            timeout: '10s',
            action: ctx => {
                signals.push(ctx.signal);
                return new Promise(resolve => ctx.signal.addEventListener('abort', resolve));
            }
        });
        await scheduler.start();
        await clock.advance('1m');
        await clock.advance('10s');
        expect(signals[0]?.aborted).toBe(true);
        expect(scheduler.get('slow')).toMatchObject({ status: 'idle', lastRun: { outcome: 'timeout', durationMs: 10_000 } });
        await clock.advance('1m');
        expect(signals).toHaveLength(2);
    });

    it('a timeout counts as a failure for dependent tasks', async () => {
        const { scheduler, clock } = makeScheduler();
        let childRan = false;
        scheduler
            .add({ name: 'slow', schedule: { every: '1m' }, timeout: 1000, action: () => new Promise(() => {}) })
            .add({ name: 'child', after: 'slow', action: () => void (childRan = true) });
        await scheduler.start();
        await clock.advance('2m');
        expect(childRan).toBe(false);
    });
});
