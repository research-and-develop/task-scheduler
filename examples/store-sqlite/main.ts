/**
 * Keeping task state and history in SQLite with SqliteStore, in the application's own database.
 *
 * The application keeps its invoices in app.db. A billing sync runs every 15 minutes, 3 times in all, and
 * writes an invoice each time. `shared: true` lets the scheduler keep its tables (all named task_scheduler_*)
 * in the same file. The service runs, stops and starts again on that file: `times` keeps counting across the
 * restart. In between, another connection reads the database, as a backup or the sqlite3 shell would (WAL
 * mode lets them read while a scheduler runs, too). The fake clock from /testing makes the time pass at
 * once; the database is a real file.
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
const path = join(dir, 'app.db');
const clock = createFakeClock(new Date(2026, 0, 5, 9, 0));

// The application's database: its own table, in WAL mode (the store leaves a shared database's mode alone).
const app = new DatabaseSync(path);
app.exec('PRAGMA journal_mode = WAL; CREATE TABLE invoices (id INTEGER PRIMARY KEY, issued TEXT NOT NULL)');

const billing: TaskDefinition = {
    name: 'billing-sync',
    schedule: { every: '15m', times: 3 },
    action: () => {
        const issued = new Date(clock.now()).toTimeString().slice(0, 5);
        app.prepare('INSERT INTO invoices (issued) VALUES (?)').run(issued);
        console.log(`  billing-sync wrote an invoice at ${issued}`);
    }
};

/** One "process": a new store on the same file, and a scheduler on it. */
async function runFor(minutes: number, label: string) {
    console.log(label);
    const store = new SqliteStore({ path, shared: true });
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
const tables = reader.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%' ORDER BY name").all();
console.log('  tables:', tables.map(row => String(row.name)).join(', '));
const runs = reader.prepare('SELECT task, outcome FROM task_scheduler_runs ORDER BY seq').all();
console.log('  task_scheduler_runs:', runs.map(row => `${String(row.task)} ${String(row.outcome)}`).join(', '));
reader.close();

const second = await runFor(60, 'second process: 09:35 to 10:35');
assert.equal(second?.runCount, 3, 'times: 3 counted across the restart');
assert.equal(second?.status, 'done');
assert.equal(app.prepare('SELECT count(*) AS n FROM invoices').get()?.n, 3);

app.close();
rmSync(dir, { recursive: true, force: true });
console.log('done');
