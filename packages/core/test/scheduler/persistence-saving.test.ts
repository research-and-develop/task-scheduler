import { describe, expect, it } from 'vitest';
import type { RunRecord } from '../../src/run/types.ts';
import type { LeaseRequest, StoredTask } from '../../src/store/store.ts';
import { createMemoryStateStore, seededRandom } from '../../src/testing.ts';
import { deferred, makeScheduler } from '../helpers/scheduler.ts';
import { makePersistent, mirroredStore } from '../helpers/persistence.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

describe('saving task state', () => {
    it('saves moments after a change, only the tasks that changed, in one call', async () => {
        const inner = createMemoryStateStore();
        const calls: string[][] = [];
        const store = {
            ...inner,
            saveTasks: (request: LeaseRequest, put: readonly StoredTask[], remove: readonly string[]) => {
                calls.push(put.map(task => task.name));
                return inner.saveTasks(request, put, remove);
            }
        };
        const run = makePersistent({ store });
        await run.scheduler
            .add({ name: 'a', schedule: { every: '1m' }, action: () => 1 })
            .add({ name: 'b', schedule: { every: '1h' }, action: () => 1 })
            .start();
        await run.clock.flush();
        expect(calls).toEqual([['a', 'b']]);
        await run.clock.advance(MINUTE);
        expect(calls.slice(1).flat()).toEqual(expect.arrayContaining(['a']));
        expect(calls.slice(1).flat()).not.toContain('b');
        const before = calls.length;
        run.scheduler.pause('a');
        run.scheduler.pause('b');
        await run.clock.flush();
        expect(calls.slice(before)).toEqual([['a', 'b']]);
        await run.scheduler.stop();
        expect(calls).toHaveLength(before + 1);
    });

    it('reports a failing save once, retries with a growing delay, and says when it works again', async () => {
        const inner = createMemoryStateStore();
        let failures = 0;
        const attempts: number[] = [];
        const store = {
            ...inner,
            saveTasks: (request: LeaseRequest, put: readonly StoredTask[], remove: readonly string[]) => {
                attempts.push(request.now);
                if (failures-- > 0) throw new Error('read-only file system');
                return inner.saveTasks(request, put, remove);
            }
        };
        const run = makePersistent({ store });
        await run.scheduler.add({ name: 'x', schedule: { every: '1h' }, action: () => 1 }).start();
        await run.clock.flush();
        attempts.length = 0;
        failures = 3;
        const t0 = run.clock.now();
        run.scheduler.pause('x');
        await run.clock.advance(10 * SECOND);
        expect(attempts.map(at => at - t0)).toEqual([0, 1000, 3000, 7000]);
        expect(run.errors.map(error => [error.message, (error.cause as Error).message])).toEqual([
            ['the store failed to save task state; retrying', 'read-only file system']
        ]);
        expect(run.messages('info')).toContain('saving task state works again');
        await run.scheduler.stop();
    });

    it('stop() waits for history writes, saves, then gives the lease back', async () => {
        const inner = createMemoryStateStore();
        const order: string[] = [];
        const write = deferred();
        const store = {
            ...inner,
            recordRun: async (record: RunRecord) => {
                await write.promise;
                order.push('recordRun');
                inner.recordRun(record);
            },
            saveTasks: (request: LeaseRequest, put: readonly StoredTask[], remove: readonly string[]) => {
                order.push(`saveTasks ${put.map(task => task.name).join()}`);
                return inner.saveTasks(request, put, remove);
            },
            release: (owner: string) => {
                order.push('release');
                inner.release(owner);
            }
        };
        const run = makePersistent({ store });
        await run.scheduler.add({ name: 'x', schedule: { every: '1h' }, action: () => 1 }).start();
        await run.scheduler.trigger('x');
        order.length = 0;
        let stopped = false;
        const stopping = run.scheduler.stop().then(() => (stopped = true));
        await run.clock.flush();
        expect(stopped).toBe(false);
        write.resolve();
        await stopping;
        expect(order[0]).toBe('recordRun');
        expect(order.at(-1)).toBe('release');
    });

    it('adds no timers with the default store', async () => {
        const run = makeScheduler();
        await run.scheduler.add({ name: 'x', schedule: { every: '1h' }, action: () => 1 }).start();
        expect(run.clock.pendingTimers()).toBe(1);
        await run.scheduler.stop();
    });
});

describe('saving task state: consistency', () => {
    it('stores exactly the runtime state after any sequence of runs, failures, pauses, updates and removes', async () => {
        const random = seededRandom(7);
        const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
        const { store, saved } = mirroredStore();
        const run = makePersistent({ store, maxConcurrent: 2 });
        const names = ['a', 'b', 'c'];
        const define = (name: string) => ({
            name,
            schedule: { every: `${1 + Math.floor(random() * 5)}m` },
            retry: { attempts: 2, delay: '10s' },
            pauseAfterFailures: 4,
            action: () => (random() < 0.4 ? new Error('flaky') : 1)
        });
        for (const name of names) run.scheduler.add(define(name));
        await run.scheduler.start();
        for (let step = 0; step < 200; step++) {
            const name = pick(names);
            const exists = run.scheduler.get(name) !== undefined;
            const action = pick(['advance', 'advance', 'trigger', 'pause', 'resume', 'update', 'remove']);
            if (!exists) run.scheduler.add(define(name));
            else if (action === 'trigger') void run.scheduler.trigger(name);
            else if (action === 'pause') run.scheduler.pause(name);
            else if (action === 'resume') run.scheduler.resume(name);
            else if (action === 'update') run.scheduler.update(name, { schedule: { every: `${1 + Math.floor(random() * 5)}m` } });
            else if (action === 'remove') run.scheduler.remove(name);
            await run.clock.advance(Math.floor(random() * 3 * MINUTE));
            await run.clock.flush();
            for (const task of run.scheduler.list()) {
                const stored = saved.get(task.name);
                expect(stored, `step ${step}: ${task.name}`).toMatchObject({
                    runCount: task.runCount,
                    consecutiveFailures: task.consecutiveFailures
                });
                expect(stored?.paused, `step ${step}: ${task.name} pause`).toEqual(
                    task.pause === undefined ? undefined : { reason: task.pause.reason, at: task.pause.at.getTime() }
                );
                expect((stored?.lastRun as RunRecord | undefined)?.id).toBe(task.lastRun?.id);
            }
            for (const name of saved.keys()) expect(run.scheduler.get(name), `step ${step}: ${name} removed`).toBeDefined();
        }
        await run.scheduler.stop();
    });
});
