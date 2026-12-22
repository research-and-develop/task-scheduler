/** Restarting on state another version of the scheduler wrote, and the reset the docs promise. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { FileStore } from '../../src/store/file-store.ts';
import { MAX_STACK } from '../../src/store/stored-run.ts';
import type { TaskDefinition } from '../../src/task/types.ts';
import { createMemoryStateStore } from '../../src/testing.ts';
import { makePersistent, mirroredStore, startPersistent } from '../helpers/persistence.ts';

const root = mkdtempSync(join(tmpdir(), 'task-scheduler-stored-versions-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let dirs = 0;
const freshDir = () => join(root, `store-${++dirs}`);

const MINUTE = 60_000;
const job = (extra: Partial<TaskDefinition> = {}): TaskDefinition =>
    ({ name: 'x', schedule: { every: '1m', times: 5 }, action: () => 1, ...extra }) as TaskDefinition;

/** A store holding the entry a scheduler saved after two runs, with `change` applied to it. */
async function after(change: (entry: Record<string, unknown>) => Record<string, unknown>) {
    const { store, saved } = mirroredStore();
    const first = await startPersistent({ store }, [job()]);
    await first.clock.advance(2 * MINUTE);
    await first.scheduler.stop();
    const entry = change({ ...saved.get('x') });
    const inner = createMemoryStateStore();
    const seed = { owner: 'seed', now: first.clock.now(), expiresAfterMs: 1 };
    inner.claim(seed);
    inner.saveTasks(seed, [{ name: 'x', state: entry }], []);
    inner.release('seed');
    return { ...mirroredStore(inner), clock: first.clock, entry };
}

describe('restarting on an entry from another version', () => {
    it('saves nothing for a restored task that has not changed, whatever the order of its fields', async () => {
        const { store, saves, clock } = await after(entry => Object.fromEntries(Object.entries({ ...entry, later: 1 }).reverse()));
        const run = makePersistent({ store, clock });
        await run.scheduler.add(job()).start();
        await clock.flush();
        await run.scheduler.stop();
        expect(saves()).toBe(0);
        expect(run.errors).toEqual([]);
    });

    it('keeps fields it does not know through saves, until the trigger changes', async () => {
        const { store, saved, clock } = await after(entry => ({ ...entry, later: { a: 1 } }));
        const run = makePersistent({ store, clock });
        await run.scheduler.add(job()).start();
        await clock.advance(MINUTE);
        expect(saved.get('x')).toMatchObject({ runCount: 3, later: { a: 1 } });
        run.scheduler.update('x', { schedule: { every: '1m', times: 9 } });
        await clock.flush();
        expect(saved.get('x')).toMatchObject({ bounds: 'bounds;times=9', later: { a: 1 } });
        run.scheduler.update('x', { schedule: { every: '2m' } });
        await clock.flush();
        expect(saved.get('x')).toMatchObject({ trigger: 'every;ms=120000' });
        expect(saved.get('x')).not.toHaveProperty('later');
        await run.scheduler.stop();
    });

    it('drops unknown fields when the code changed the trigger, and when a removed task is added again', async () => {
        const changed = await after(entry => ({ ...entry, later: 1 }));
        const run = makePersistent({ store: changed.store, clock: changed.clock });
        await run.scheduler.add(job({ schedule: { every: '2m' } })).start();
        await run.scheduler.stop();
        expect(changed.saved.get('x')).toMatchObject({ runCount: 2, trigger: 'every;ms=120000' });
        expect(changed.saved.get('x')).not.toHaveProperty('later');

        const removed = await after(entry => ({ ...entry, later: 1 }));
        const again = makePersistent({ store: removed.store, clock: removed.clock });
        await again.scheduler.add(job()).start();
        again.scheduler.remove('x');
        again.scheduler.add(job());
        await again.scheduler.stop();
        expect(removed.saved.get('x')).toMatchObject({ runCount: 0 });
        expect(removed.saved.get('x')).not.toHaveProperty('later');
    });

    it('never overwrites an entry whose trigger key a newer version wrote', async () => {
        const { store, saves, clock } = await after(entry => ({ ...entry, keyVersion: 2 }));
        const run = makePersistent({ store, clock });
        await run.scheduler.add(job()).start();
        expect(run.errors).toEqual([expect.objectContaining({ code: ErrorCode.STORE_INVALID, task: 'x' })]);
        expect(run.errors[0]?.message).toContain('was written by a newer version of the scheduler (trigger key v2); the task starts fresh');
        await clock.advance(3 * MINUTE);
        await run.scheduler.stop();
        expect(saves()).toBe(0);
    });

    it('starts only the schedule counts over for an entry without a key version', async () => {
        const { store, saved, clock } = await after(({ keyVersion: _version, ...entry }) => entry);
        const run = makePersistent({ store, clock });
        await run.scheduler.add(job()).start();
        await run.scheduler.stop();
        expect(run.errors).toEqual([]);
        expect(saved.get('x')).toMatchObject({ keyVersion: 1, runCount: 2, occurrences: 0 });
    });
});

describe('restarting on an entry with fields that cannot be read', () => {
    it('keeps a task paused for a reason it does not know, says so, and stores that reason until resume()', async () => {
        const { store, saved, clock, entry } = await after(old => ({ ...old, paused: { reason: 'maintenance', at: old.coveredUntil } }));
        const run = makePersistent({ store, clock });
        await run.scheduler.add(job()).start();
        expect(run.errors).toEqual([expect.objectContaining({ code: ErrorCode.STORE_INVALID, task: 'x' })]);
        expect(run.errors[0]?.message).toMatch(/^the stored state of task "x" has fields this version can't read: "paused" is .*: the task stays paused$/);
        await clock.advance(5 * MINUTE);
        expect(run.scheduler.get('x')).toMatchObject({ status: 'paused', runCount: 2 });
        await run.scheduler.trigger('x');
        await clock.flush();
        expect(saved.get('x')).toMatchObject({ runCount: 3, paused: entry.paused });
        run.scheduler.resume('x');
        await clock.flush();
        expect(saved.get('x')).not.toHaveProperty('paused');
        await run.scheduler.stop();
    });

    it('starts the schedule counts over for a bad time, replaces it, and reports it once', async () => {
        const { store, saved, clock } = await after(entry => ({ ...entry, coveredUntil: 'yesterday' }));
        const run = makePersistent({ store, clock });
        await run.scheduler.add(job()).start();
        expect(run.errors.map(error => error.message)).toEqual([expect.stringContaining('its schedule counts start over')]);
        await run.scheduler.stop();
        expect(saved.get('x')).toMatchObject({ runCount: 2, occurrences: 0, coveredUntil: expect.any(Number) });
        const next = makePersistent({ store, clock });
        await next.scheduler.add(job()).start();
        expect(next.errors).toEqual([]);
        await next.scheduler.stop();
    });
});

describe('what a store is given and what users may reset', () => {
    it('caps a huge error in history and stored state, not in events and snapshots', async () => {
        const { store, saved } = mirroredStore();
        const run = makePersistent({ store });
        const error = Object.assign(new Error('boom'), { stack: 's'.repeat(100_000) });
        const lengths: (number | undefined)[] = [];
        run.scheduler.on('run:finished', record => lengths.push(record.error?.stack?.length));
        await run.scheduler.add(job({ action: () => error })).start();
        await run.scheduler.trigger('x');
        await run.clock.flush();
        lengths.push(run.scheduler.get('x')?.lastRun?.error?.stack?.length);
        expect(lengths).toEqual([100_000, 100_000]);
        const { runs } = await run.scheduler.history({ task: 'x' });
        expect(runs[0]?.error?.stack).toHaveLength(MAX_STACK);
        for (const field of ['lastRun', 'lastFailure']) {
            expect(saved.get('x')).toMatchObject({ [field]: { error: { stack: expect.stringMatching(/^s+…$/) } } });
        }
        await run.scheduler.stop();
    });

    it("resets one task when its key under tasks in FileStore's state.json is deleted", async () => {
        const dir = freshDir();
        const other = job({ name: 'other' });
        const first = await startPersistent({ store: new FileStore({ dir }) }, [job(), other]);
        await first.clock.advance(2 * MINUTE);
        await first.scheduler.stop();
        const path = join(dir, 'state.json');
        const state = JSON.parse(readFileSync(path, 'utf8')) as { tasks: Record<string, unknown> };
        delete state.tasks.x;
        writeFileSync(path, JSON.stringify(state));
        const second = await startPersistent({ store: new FileStore({ dir }), clock: first.clock }, [job(), other]);
        expect(second.scheduler.get('x')?.runCount).toBe(0);
        expect(second.scheduler.get('other')?.runCount).toBe(2);
        expect(second.errors).toEqual([]);
        await second.scheduler.stop();
    });
});
