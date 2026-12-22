/** `stop()` with a store that fails or hangs: it always ends, and says what couldn't be saved. */
import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import type { StateStore } from '../../src/store/store.ts';
import { createMemoryStateStore } from '../../src/testing.ts';
import { makePersistent } from '../helpers/persistence.ts';

const SECOND = 1000;
const never = () => new Promise<never>(() => {});

/** A running scheduler with an unsaved change and `broken` in place of the store's own methods. */
async function withBrokenStore(broken: Partial<StateStore>, options: { gracePeriod?: string } = {}) {
    const inner = createMemoryStateStore();
    let current: StateStore = inner;
    const store: StateStore = {
        recordRun: run => current.recordRun(run),
        listRuns: query => current.listRuns(query),
        claim: request => current.claim(request),
        renew: request => current.renew(request),
        saveTasks: (...args) => current.saveTasks(...args),
        release: owner => current.release(owner)
    };
    const run = makePersistent({ store, ...options });
    await run.scheduler.add({ name: 'x', schedule: { every: '1d' }, action: () => 1 }).start();
    await run.clock.flush();
    const savedAt = run.clock.now();
    await run.clock.advance('5s');
    current = { ...inner, ...broken };
    run.scheduler.pause('x');
    /** Stops, and returns after how many (fake) seconds it was done. */
    const stop = async () => {
        const from = run.clock.now();
        let done: number | undefined;
        const stopping = run.scheduler.stop().then(() => (done = (run.clock.now() - from) / SECOND));
        for (let seconds = 0; seconds < 90 && done === undefined; seconds++) await run.clock.advance('1s');
        await stopping;
        return done ?? Infinity;
    };
    return { ...run, inner, savedAt, stop };
}
const reported = (errors: readonly Error[]) => errors.map(error => [error.message, (error.cause as Error).message]);

describe('the final save', () => {
    it('tries three times with a pause in between, then reports what is lost, past the report of the failure before', async () => {
        const at: number[] = [];
        const saveTasks: StateStore['saveTasks'] = ({ now }) => {
            at.push(now);
            throw new Error('disk full');
        };
        const run = await withBrokenStore({ saveTasks });
        expect(await run.stop()).toBeLessThanOrEqual(1);
        expect(at.slice(-3).map(time => time - (at.at(-3) ?? 0))).toEqual([0, 100, 200]);
        expect(reported(run.errors)).toEqual([
            ['the store failed to save task state; retrying', 'disk full'],
            [`the final save failed; changes since ${new Date(run.savedAt).toISOString()} are lost`, 'disk full']
        ]);
        expect(run.errors[1]).toMatchObject({ code: ErrorCode.INTERNAL });
        run.inner.claim({ owner: 'next', now: run.clock.now(), expiresAfterMs: 30_000 }); // the lease was given back
    });

    it('reports nothing lost when the last try works', async () => {
        let tries = 0;
        const run = await withBrokenStore({
            saveTasks(...args) {
                if (++tries < 3) throw new Error('busy');
                return run.inner.saveTasks(...args);
            }
        });
        await run.stop();
        expect(tries).toBe(3);
        expect(reported(run.errors)).toEqual([['the store failed to save task state; retrying', 'busy']]);
        const { tasks } = await run.inner.claim({ owner: 'next', now: run.clock.now(), expiresAfterMs: 30_000 });
        expect(tasks).toEqual([{ name: 'x', state: expect.objectContaining({ paused: expect.anything() }) }]);
    });

    it.each([['30s', 30], ['12s', 12], ['1s', 5], ['1h', 30]])(
        'waits for a save that hangs only for the rest of a grace period of %s, within 5 to 30 s',
        async (gracePeriod, seconds) => {
            const run = await withBrokenStore({ saveTasks: never }, { gracePeriod });
            expect(await run.stop()).toBe(seconds);
            expect(run.scheduler.state).toBe('stopped');
            expect(reported(run.errors)).toEqual([[expect.stringMatching(/^the final save failed; changes since/), `the store didn't answer within ${seconds}s`]]);
        }
    );

    it('still saves when a history write hangs', async () => {
        const run = await withBrokenStore({ recordRun: never }, { gracePeriod: '10s' });
        await run.scheduler.trigger('x');
        expect(await run.stop()).toBe(10);
        expect(reported(run.errors)).toEqual([['the last runs may be missing from the history', "the store didn't answer within 10s"]]);
        const { tasks } = await run.inner.claim({ owner: 'next', now: run.clock.now(), expiresAfterMs: 30_000 });
        expect(tasks).toEqual([{ name: 'x', state: expect.objectContaining({ runCount: 1, paused: expect.anything() }) }]);
    });

    it('stops waiting for a release that hangs after 5 s; the lease then expires', async () => {
        const run = await withBrokenStore({ release: never });
        expect(await run.stop()).toBe(5);
        expect(reported(run.errors)).toEqual([['the store failed to release its lease', "the store didn't answer within 5s"]]);
    });

    it('stops while a claim hangs, and gives the store back if the answer still comes', async () => {
        const inner = createMemoryStateStore();
        let answer!: () => void;
        const claim: StateStore['claim'] = request => new Promise(resolve => (answer = () => resolve(inner.claim(request))));
        const run = makePersistent({ store: { ...inner, claim } });
        const started = expect(run.scheduler.start()).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
        const stopped = run.scheduler.stop();
        await run.clock.advance('5s');
        await stopped;
        expect(run.scheduler.state).toBe('stopped');
        answer();
        await started;
        await inner.claim({ owner: 'next', now: run.clock.now(), expiresAfterMs: 30_000 });
    });
});
