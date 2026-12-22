import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ErrorCode, type LeaseRequest, type RunRecord } from '@research-and-develop/task-scheduler';
import { storeContract } from '@research-and-develop/task-scheduler/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { SqliteStore } from '../src/index.ts';

const root = mkdtempSync(join(tmpdir(), 'task-scheduler-sqlite-'));
const opened: SqliteStore[] = [];
afterAll(() => {
    for (const store of opened) store.close();
    rmSync(root, { recursive: true, force: true });
});
let files = 0;
const freshPath = () => join(root, `store-${++files}`, 'scheduler.db');
const open = (options: Partial<ConstructorParameters<typeof SqliteStore>[0]> = {}) => {
    const store = new SqliteStore({ path: freshPath(), ...options });
    opened.push(store);
    return store;
};

storeContract({ describe, it }, () => open());
describe('with flush: false', () => storeContract({ describe, it }, () => open({ flush: false })));
describe("on ':memory:'", () => storeContract({ describe, it }, () => open({ path: ':memory:' })));
describe("shared with an application's tables, in rollback-journal mode", () =>
    storeContract({ describe, it }, () => open({ path: appDatabase(), shared: true }))
);

const T0 = Date.UTC(2026, 0, 1);
const as = (owner: string, now = T0): LeaseRequest => ({ owner, now, expiresAfterMs: 30_000 });
const code = (code: string, message?: string) =>
    expect.objectContaining({ code, ...(message === undefined ? {} : { message: expect.stringContaining(message) }) });
let ids = 0;
const run = (task: string, id = `r${++ids}`): RunRecord => ({
    id,
    task,
    trigger: 'manual',
    attempt: 1,
    scheduledFor: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 1000,
    outcome: 'success',
    exitCode: 0
});

describe('SqliteStore', () => {
    it('needs a path and a valid historyLimit', () => {
        expect(() => new SqliteStore({ path: '' })).toThrow(TypeError);
        expect(() => new SqliteStore({ path: freshPath(), historyLimit: 1.5 })).toThrow(RangeError);
    });

    it('refuses a second instance on the same file while the lease is live, and takes over after it expires', () => {
        const path = freshPath();
        const first = open({ path });
        first.claim(as('host:1:abc'));
        const second = open({ path });
        expect(() => second.claim(as('b', T0 + 29_999))).toThrow(code(ErrorCode.STORE_LOCKED, `${path} is held by host:1:abc, renewed 30s ago`));
        const claim = second.claim(as('b', T0 + 30_000));
        expect(claim.tookOverFrom).toEqual({ owner: 'host:1:abc', renewedAt: T0 });
        expect(claim.location).toBe(path);
        expect(() => first.saveTasks(as('host:1:abc', T0 + 30_001), [{ name: 'x', state: 1 }], [])).toThrow(code(ErrorCode.STORE_LOCKED));
        expect(() => first.renew(as('host:1:abc', T0 + 30_001))).toThrow(code(ErrorCode.STORE_LOCKED, 'is held by b'));
    });

    it('claims, releases and claims again in one process, on the same and a new instance, with no takeover reported', () => {
        const path = freshPath();
        const store = open({ path });
        store.claim(as('a'));
        store.saveTasks(as('a', T0 + 5), [{ name: 'x', state: { runCount: 1 } }], []);
        store.release('a');
        expect(store.claim(as('b'))).toEqual({ tasks: [{ name: 'x', state: { runCount: 1 } }], location: path, lastSavedAt: T0 + 5 });
        store.release('b');
        store.close();
        expect(open({ path }).claim(as('c')).tasks).toHaveLength(1);
    });

    it('closes idempotently, and reopens on the next call', async () => {
        const store = open();
        store.recordRun(run('a', 'one'));
        store.close();
        store.close();
        expect((await store.listRuns({ limit: 10 })).runs.map(r => r.id)).toEqual(['one']);
    });

    it('keeps the last historyLimit runs per task', async () => {
        const store = open({ historyLimit: 2 });
        for (const id of ['a1', 'a2', 'a3']) store.recordRun(run('a', id));
        store.recordRun(run('b', 'b1'));
        expect((await store.listRuns({ limit: 10 })).runs.map(r => r.id)).toEqual(['b1', 'a3', 'a2']);
        const none = open({ historyLimit: 0 });
        none.recordRun(run('a'));
        expect((await none.listRuns({ limit: 10 })).runs).toEqual([]);
    });

    it('takes any number of tasks in one history query', async () => {
        const store = open();
        for (const task of ['a', 'b', 'c']) store.recordRun(run(task, task));
        const many = Array.from({ length: 40_000 }, (_, i) => `task-${i}`);
        expect((await store.listRuns({ limit: 10, tasks: many })).runs).toEqual([]);
        const first = await store.listRuns({ limit: 1, tasks: ['a', ...many, 'c'] });
        expect(first.runs.map(r => r.id)).toEqual(['c']);
        const rest = await store.listRuns({ limit: 1, tasks: ['a', ...many, 'c'], cursor: first.next as string });
        expect([rest.runs.map(r => r.id), rest.next]).toEqual([['a'], undefined]);
    });

    it("changes nothing when a state can't be JSON, and says which task it is", () => {
        const store = open();
        store.claim(as('a'));
        store.saveTasks(as('a'), [{ name: 'x', state: 1 }], []);
        expect(() => store.saveTasks(as('a'), [{ name: 'fine', state: 2 }, { name: 'y', state: 10n }], ['x'])).toThrow(
            code(ErrorCode.INVALID_ARGUMENT, `the state of task "y" can't be saved as JSON: `)
        );
        store.release('a');
        expect(store.claim(as('b')).tasks).toEqual([{ name: 'x', state: 1 }]);
    });

    it('passes a stored state that is not JSON on as text, so only that task is reset', () => {
        const path = freshPath();
        open({ path }).listRuns({ limit: 1 });
        const db = new DatabaseSync(path);
        db.prepare('INSERT INTO task_scheduler_tasks (name, state) VALUES (?, ?)').run('broken', '{ not json');
        db.close();
        expect(open({ path }).claim(as('a')).tasks).toEqual([{ name: 'broken', state: '{ not json' }]);
    });

    it('lets another connection read while it holds the store (WAL)', () => {
        const path = freshPath();
        const store = open({ path });
        store.claim(as('a'));
        store.saveTasks(as('a'), [{ name: 'x', state: 1 }], []);
        const reader = new DatabaseSync(path, { readOnly: true });
        expect(reader.prepare('SELECT name FROM task_scheduler_tasks').all()).toEqual([expect.objectContaining({ name: 'x' })]);
        expect(reader.prepare('PRAGMA journal_mode').get()).toEqual(expect.objectContaining({ journal_mode: 'wal' }));
        reader.close();
    });
});

describe('SqliteStore: files it cannot use', () => {
    it('fails with STORE_INVALID for a file that is not a database', () => {
        const path = freshPath();
        mkdirFor(path);
        writeFileSync(path, 'this is not a SQLite database, just some text that is long enough to fill a header');
        expect(() => open({ path }).claim(as('a'))).toThrow(code(ErrorCode.STORE_INVALID, `${path} isn't a SQLite database; restore it from a backup`));
    });

    it('fails with STORE_INVALID for a database written by a newer version, and leaves it alone', () => {
        const path = freshPath();
        mkdirFor(path);
        const db = new DatabaseSync(path);
        db.exec("CREATE TABLE task_scheduler_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO task_scheduler_meta VALUES ('schema_version', '2')");
        db.close();
        expect(() => open({ path }).claim(as('a'))).toThrow(code(ErrorCode.STORE_INVALID, 'was written by a newer version of the store (schema version 2'));
        const check = new DatabaseSync(path);
        expect(tables(check)).toEqual(['task_scheduler_meta']);
        check.close();
    });

    it('refuses a database that holds other tables unless shared: true', () => {
        expect(() => open({ path: appDatabase() }).claim(as('a'))).toThrow(
            code(ErrorCode.STORE_INVALID, "holds other tables (customers); pass shared: true to keep the scheduler's tables alongside them")
        );
    });

    it('refuses task-scheduler tables without a schema version', () => {
        const path = freshPath();
        mkdirFor(path);
        const db = new DatabaseSync(path);
        db.exec('CREATE TABLE task_scheduler_tasks (name TEXT)');
        db.close();
        expect(() => open({ path, shared: true }).claim(as('a'))).toThrow(
            code(ErrorCode.STORE_INVALID, 'has task-scheduler tables (task_scheduler_tasks) but no schema version in task_scheduler_meta')
        );
    });

    it('reports a database another connection is writing as INTERNAL, after a short wait', () => {
        const path = freshPath();
        const store = open({ path });
        store.claim(as('a'));
        const writer = new DatabaseSync(path);
        writer.exec('BEGIN IMMEDIATE');
        try {
            expect(() => store.renew(as('a', T0 + 10_000))).toThrow(
                code(ErrorCode.INTERNAL, `couldn't renew the lease in ${path}: another connection is writing to it`)
            );
        } finally {
            writer.exec('ROLLBACK');
            writer.close();
        }
        store.renew(as('a', T0 + 10_000));
    });
});

describe("SqliteStore: shared with an application's database", () => {
    it("adds only task_scheduler_ tables, and leaves the application's tables, user_version and journal mode alone", () => {
        const path = appDatabase();
        const store = open({ path, shared: true });
        store.claim(as('a'));
        store.saveTasks(as('a'), [{ name: 'x', state: 1 }], []);
        store.recordRun(run('x'));
        store.release('a');
        store.close();
        const db = new DatabaseSync(path);
        expect(tables(db)).toEqual([
            'customers',
            'task_scheduler_lease',
            'task_scheduler_meta',
            'task_scheduler_runs',
            'task_scheduler_tasks'
        ]);
        expect(db.prepare('SELECT name FROM customers').all()).toEqual([expect.objectContaining({ name: 'Ada' })]);
        expect(db.prepare('PRAGMA user_version').get()).toEqual(expect.objectContaining({ user_version: 7 }));
        expect(db.prepare('PRAGMA journal_mode').get()).toEqual(expect.objectContaining({ journal_mode: 'delete' }));
        db.close();
        expect(open({ path, shared: true }).claim(as('b')).tasks).toEqual([{ name: 'x', state: 1 }]);
    });

    it('keeps a database the application put in WAL mode in WAL mode, with an application connection open', async () => {
        const path = appDatabase('wal');
        const app = new DatabaseSync(path);
        try {
            const store = open({ path, shared: true });
            store.claim(as('a'));
            app.prepare('INSERT INTO customers (name) VALUES (?)').run('Grace');
            store.recordRun(run('x', 'one'));
            expect((await store.listRuns({ limit: 5 })).runs.map(r => r.id)).toEqual(['one']);
            expect(app.prepare('SELECT count(*) AS n FROM customers').get()).toEqual({ n: 2 });
            expect(app.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
        } finally {
            app.close();
        }
    });
});

/** A database an application made: a customers table with one row, user_version 7, and the given journal mode. */
function appDatabase(journalMode = 'delete'): string {
    const path = freshPath();
    mkdirFor(path);
    const db = new DatabaseSync(path);
    db.exec(`PRAGMA journal_mode = ${journalMode}; PRAGMA user_version = 7; CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT);`);
    db.prepare('INSERT INTO customers (name) VALUES (?)').run('Ada');
    db.close();
    return path;
}

const tables = (db: DatabaseSync) =>
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%' ORDER BY name").all().map(row => row.name);

/** The store creates its directory itself; raw connections in these tests need it first. */
function mkdirFor(path: string): void {
    mkdirSync(dirname(path), { recursive: true });
}
