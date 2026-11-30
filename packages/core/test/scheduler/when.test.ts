import { describe, expect, it } from 'vitest';
import type { RunSummary } from '../../src/run/types.ts';
import { deferred, makeScheduler } from '../helpers/scheduler.ts';

const fail = () => {
    throw new Error('parent broke');
};

interface Seen {
    input: unknown;
    chain: readonly RunSummary[];
}

/** Adds the parents (triggered by hand) and a child that records what each of its runs saw. */
async function setup(parents: Record<string, () => unknown>, child: { after: string | string[]; when?: 'succeeded' | 'failed' | 'finished' }) {
    const { scheduler, clock } = makeScheduler();
    const seen: Seen[] = [];
    const skipped: string[] = [];
    for (const [name, action] of Object.entries(parents)) {
        scheduler.add({ name, schedule: { every: '1d' }, action });
    }
    scheduler.add({ name: 'child', ...child, overlap: 'queue', action: ctx => void seen.push({ input: ctx.input, chain: ctx.chain }) });
    scheduler.on('run:skipped', event => skipped.push(`${event.task}: ${event.reason}`));
    await scheduler.start();
    const run = async (name: string) => {
        await scheduler.trigger(name);
        await clock.flush();
    };
    return { scheduler, seen, skipped, run };
}

describe('when: which parent outcomes trigger a child (judged at sequence end)', () => {
    describe('succeeded (the default)', () => {
        it('one parent: each succeeded sequence, with its result as input; a failure skips the child', async () => {
            let ok = true;
            const { seen, skipped, run } = await setup({ load: () => (ok ? 'rows' : fail()) }, { after: 'load' });
            await run('load');
            ok = false;
            await run('load');
            expect(seen.map(s => s.input)).toEqual(['rows']);
            expect(skipped).toEqual(['child: parent-failed']);
        });

        it('several parents: joins every success since the last run (fan-in)', async () => {
            const { seen, run } = await setup({ a: () => 1, b: () => 2 }, { after: ['a', 'b'], when: 'succeeded' });
            await run('a');
            expect(seen).toHaveLength(0);
            await run('b');
            expect(seen.map(s => s.input)).toEqual([{ a: 1, b: 2 }]);
        });
    });

    describe('failed', () => {
        it('one parent: each failed sequence runs the child with input undefined and the failure in chain[0]', async () => {
            let ok = false;
            const { seen, skipped, run } = await setup({ load: () => (ok ? 'rows' : fail()) }, { after: 'load', when: 'failed' });
            await run('load');
            ok = true;
            await run('load'); // a success is ignored silently: no run, no skip
            expect(seen).toHaveLength(1);
            expect(seen[0]?.input).toBeUndefined();
            expect(seen[0]?.chain[0]).toMatchObject({ task: 'load', outcome: 'failure', error: { message: 'parent broke' } });
            expect(seen[0]?.chain[0]?.result).toBeUndefined();
            expect(skipped).toEqual([]);
        });

        it('several parents: no join, each failure of any listed parent runs it', async () => {
            const { seen, run } = await setup({ a: fail, b: fail, c: () => 1 }, { after: ['a', 'b', 'c'], when: 'failed' });
            await run('a');
            await run('c');
            await run('b');
            expect(seen.map(s => [s.input, s.chain[0]?.task])).toEqual([
                [undefined, 'a'],
                [undefined, 'b']
            ]);
        });

        it('timeouts and cancelled runs are failures too', async () => {
            const { scheduler, clock } = makeScheduler();
            const outcomes: string[] = [];
            scheduler
                .add({ name: 'slow', schedule: { every: '1d' }, timeout: '1s', action: () => new Promise(() => {}) })
                .add({ name: 'alert', after: 'slow', when: 'failed', overlap: 'queue', action: ctx => void outcomes.push(ctx.chain[0]!.outcome) });
            await scheduler.start();
            void scheduler.trigger('slow');
            await clock.advance('2s');
            scheduler.on('run:started', run => run.task === 'slow' && scheduler.cancel(run.id));
            await scheduler.trigger('slow');
            await clock.flush();
            expect(outcomes).toEqual(['timeout', 'cancelled']);
        });
    });

    describe('finished', () => {
        it('one parent: each sequence end, with the result or undefined for a failure', async () => {
            let ok = true;
            const { seen, skipped, run } = await setup({ load: () => (ok ? 'rows' : fail()) }, { after: 'load', when: 'finished' });
            await run('load');
            ok = false;
            await run('load');
            expect(seen.map(s => [s.input, s.chain[0]?.outcome])).toEqual([
                ['rows', 'success'],
                [undefined, 'failure']
            ]);
            expect(skipped).toEqual([]);
        });

        it('several parents: joins every finish, and the input has every parent key', async () => {
            const { seen, run } = await setup({ a: () => 1, b: fail }, { after: ['a', 'b'], when: 'finished' });
            await run('b');
            expect(seen).toHaveLength(0);
            await run('a');
            expect(seen).toHaveLength(1);
            expect(seen[0]?.input).toEqual({ a: 1, b: undefined });
            expect(Object.keys(seen[0]?.input as object)).toEqual(['a', 'b']);
        });

        it('a newer finish of the same parent replaces the older one: one run, with the latest', async () => {
            let n = 0;
            const { seen, run } = await setup({ a: () => ++n, b: () => 'b' }, { after: ['a', 'b'], when: 'finished' });
            await run('a');
            await run('a');
            await run('b');
            expect(seen.map(s => s.input)).toEqual([{ a: 2, b: 'b' }]);
        });
    });

    it('a retried parent is judged once, at the end of its sequence', async () => {
        const { scheduler, clock } = makeScheduler();
        const triggered: string[] = [];
        let attempts = 0;
        scheduler
            .add({ name: 'flaky', schedule: { every: '1d' }, retry: { attempts: 3, delay: '1s' }, action: () => (++attempts < 3 ? fail() : 'ok') })
            .add({ name: 'on-fail', after: 'flaky', when: 'failed', action: () => void triggered.push('failed') })
            .add({ name: 'on-end', after: 'flaky', when: 'finished', action: () => void triggered.push('finished') });
        await scheduler.start();
        void scheduler.trigger('flaky');
        await clock.advance('10s');
        expect(attempts).toBe(3);
        expect(triggered).toEqual(['finished']);
    });

    it('an abandoned sequence triggers no child, whatever its when', async () => {
        const { scheduler, clock } = makeScheduler();
        const triggered: string[] = [];
        scheduler
            .add({ name: 'flaky', schedule: { every: '1d' }, retry: { attempts: 3, delay: '1m' }, action: fail })
            .add({ name: 'on-fail', after: 'flaky', when: 'failed', action: () => void triggered.push('failed') })
            .add({ name: 'on-end', after: 'flaky', when: 'finished', action: () => void triggered.push('finished') });
        await scheduler.start();
        const result = scheduler.trigger('flaky');
        await clock.flush();
        scheduler.pause('flaky');
        expect(await result).toMatchObject({ outcome: 'failure', attempt: 1 });
        await clock.advance('1h');
        expect(triggered).toEqual([]);
    });

    it('two parents failing at once give a failure handler two runs; overlap skip drops the second', async () => {
        const { scheduler, clock } = makeScheduler();
        const gate = deferred();
        const skipped: string[] = [];
        let runs = 0;
        scheduler
            .add({ name: 'a', schedule: { hours: 12 }, action: fail })
            .add({ name: 'b', schedule: { hours: 12 }, action: fail })
            .add({ name: 'alert', after: ['a', 'b'], when: 'failed', action: () => (runs++, gate.promise) });
        scheduler.on('run:skipped', event => skipped.push(event.reason));
        await scheduler.start();
        await clock.advance('3h');
        gate.resolve();
        await clock.flush();
        expect(runs).toBe(1);
        expect(skipped).toEqual(['overlap']);
    });
});
