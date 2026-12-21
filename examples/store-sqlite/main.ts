/**
 * Keeping task state and history in SQLite with SqliteStore.
 *
 * A billing sync runs every 15 minutes, 3 times in all. The service runs, stops and starts again
 * on the same database file: `times` keeps counting across the restart. In between, another connection
 * reads the database, as a backup or the sqlite3 shell would (WAL mode lets them read while a scheduler
 * runs, too). The fake clock from /testing makes the time pass at once; the database is a real file.
 *
 *   npm run build && node examples/store-sqlite/main.ts
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createScheduler, silentLogger, type TaskDefinition } from '@research-and-develop/task-scheduler';
import { SqliteStore } from '@research-and-develop/task-scheduler-store-sqlite';
import { createFakeClock } from '@research-and-develop/task-scheduler/testing';

const dir = mkdtempSync(join(tmpdir(), 'task-scheduler-sqlite-example-'));
const path = join(dir, 'scheduler.db');
const clock = createFakeClock(new Date(2026, 0, 5, 9, 0));

const billing: TaskDefinition = {
    name: 'billing-sync',
    schedule: { every: '15m', times: 3 },
    action: ctx => console.log(`  billing-sync run ${ctx.run.id.slice(0, 8)} at ${new Date(clock.now()).toTimeString().slice(0, 5)}`)
};

/** One "process": a new store on the same file, and a scheduler on it. */
async function runFor(minutes: number, label: string) {
    console.log(label);
    const store = new SqliteStore({ path });
    const scheduler = createScheduler({ store, clock, logger: silentLogger }).add(billing);
    await scheduler.start();
    await clock.advance(`${minutes}m`);
    const snapshot = scheduler.get('billing-sync');
    await scheduler.stop();
    store.close(); // the scheduler never closes a store
    return snapshot;
}

const first = await runFor(35, 'first process: 09:00 to 09:35');
assert.equal(first?.runCount, 2);

// Another connection, read-only: what a backup or the sqlite3 shell sees.
const reader = new DatabaseSync(path, { readOnly: true });
const rows = reader.prepare('SELECT task, outcome FROM runs ORDER BY seq').all();
console.log('  runs table:', rows.map(row => `${String(row.task)} ${String(row.outcome)}`).join(', '));
reader.close();

const second = await runFor(60, 'second process: 09:35 to 10:35');
assert.equal(second?.runCount, 3, 'times: 3 counted across the restart');
assert.equal(second?.status, 'done');

rmSync(dir, { recursive: true, force: true });
console.log('done');
