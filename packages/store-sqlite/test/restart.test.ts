import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createScheduler, ErrorCode, type LogEntry, type TaskDefinition } from '@research-and-develop/task-scheduler';
import { createFakeClock, simulateCrash, type FakeClock } from '@research-and-develop/task-scheduler/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { SqliteStore } from '../src/index.ts';

const root = mkdtempSync(join(tmpdir(), 'task-scheduler-sqlite-restart-'));
const stores: SqliteStore[] = [];
afterAll(() => {
    for (const store of stores) store.close();
    rmSync(root, { recursive: true, force: true });
});
let files = 0;
const freshPath = () => join(root, `restart-${++files}.db`);

const MINUTE = 60_000;
const thrice: TaskDefinition = { name: 'thrice', schedule: { every: '1m', times: 3 }, action: () => 1 };

/** A scheduler on a new SqliteStore instance for `path`, as a new process would make. */
function boot(path: string, clock: FakeClock) {
    const store = new SqliteStore({ path, flush: false });
    stores.push(store);
    const logs: LogEntry[] = [];
    const errors: Error[] = [];
    let id = 0;
    const scheduler = createScheduler({ store, clock, createId: () => `run-${++id}`, logger: { log: entry => void logs.push(entry) } });
    scheduler.on('scheduler:error', error => errors.push(error));
    scheduler.add(thrice);
    const messages = (level: LogEntry['level']) => logs.filter(entry => entry.level === level).map(entry => entry.message);
    return { scheduler, store, errors, messages };
}

describe('restarting on a SqliteStore', () => {
    it('keeps counts and history across restarts, each on a new connection', async () => {
        const path = freshPath();
        const clock = createFakeClock(Date.UTC(2026, 0, 5, 8));
        const first = boot(path, clock);
        await first.scheduler.start();
        await clock.advance(2 * MINUTE);
        await first.scheduler.stop();
        first.store.close();

        const second = boot(path, clock);
        await second.scheduler.start();
        expect(second.messages('info')[0]).toMatch(/restored 1 from .*restart-\d+\.db \(last saved/);
        await clock.advance(10 * MINUTE);
        expect(second.scheduler.get('thrice')).toMatchObject({ runCount: 3, status: 'done' });
        const history = await second.scheduler.history({ task: 'thrice' });
        expect(history.runs.map(run => run.id)).toEqual(['run-1', 'run-2', 'run-1']);
        await second.scheduler.stop();
        expect([...first.errors, ...second.errors]).toEqual([]);
    });

    it('waits while a crashed scheduler still holds the lease, then takes over and says so', async () => {
        const path = freshPath();
        const clock = createFakeClock(Date.UTC(2026, 0, 5, 8));
        const first = boot(path, clock);
        await first.scheduler.start();
        await clock.advance(MINUTE);
        await simulateCrash(first.scheduler);

        const second = boot(path, clock);
        const starting = second.scheduler.start();
        await clock.advance(40_000);
        await starting;
        expect(second.messages('info')[0]).toMatch(/^waiting for the store: .* is held by /);
        expect(second.messages('warn')).toEqual([expect.stringMatching(/^took over .* which never gave it back/)]);
        expect(second.scheduler.get('thrice')?.runCount).toBe(1);
        await second.scheduler.stop();
    });

    it('resets one task when its row in task_scheduler_tasks is deleted, as documented', async () => {
        const path = freshPath();
        const clock = createFakeClock(Date.UTC(2026, 0, 5, 8));
        const first = boot(path, clock);
        first.scheduler.add({ ...thrice, name: 'other' });
        await first.scheduler.start();
        await clock.advance(2 * MINUTE);
        await first.scheduler.stop();
        const db = new DatabaseSync(path);
        db.prepare('DELETE FROM task_scheduler_tasks WHERE name = ?').run('thrice');
        db.close();

        const second = boot(path, clock);
        second.scheduler.add({ ...thrice, name: 'other' });
        await second.scheduler.start();
        expect(second.scheduler.get('thrice')?.runCount).toBe(0);
        expect(second.scheduler.get('other')?.runCount).toBe(2);
        await second.scheduler.stop();
        expect(second.errors).toEqual([]);
    });

    it('keeps fields from a newer version in an entry through its own saves', async () => {
        const path = freshPath();
        const clock = createFakeClock(Date.UTC(2026, 0, 5, 8));
        const first = boot(path, clock);
        await first.scheduler.start();
        await clock.advance(MINUTE);
        await first.scheduler.stop();
        const db = new DatabaseSync(path);
        db.exec("UPDATE task_scheduler_tasks SET state = json_set(state, '$.later', json('{\"a\":1}'))");

        const second = boot(path, clock);
        await second.scheduler.start();
        await clock.advance(MINUTE);
        await second.scheduler.stop();
        const { state } = db.prepare('SELECT state FROM task_scheduler_tasks').get() as { state: string };
        db.close();
        expect(JSON.parse(state)).toMatchObject({ runCount: 2, later: { a: 1 } });
        expect(second.errors).toEqual([]);
    });

    it('makes start() reject with STORE_INVALID for a file that is not a store', async () => {
        const path = freshPath();
        const db = new DatabaseSync(path);
        db.exec('CREATE TABLE other (id INTEGER)');
        db.close();
        const { scheduler } = boot(path, createFakeClock(0));
        await expect(scheduler.start()).rejects.toMatchObject({ code: ErrorCode.STORE_INVALID });
        expect(scheduler.state).toBe('idle');
    });
});
