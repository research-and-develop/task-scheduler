import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ErrorCode, type RunRecord } from '@research-and-develop/task-scheduler';
import { afterAll, describe, expect, it } from 'vitest';
import { SqliteStore } from '../src/index.ts';
import { SCHEMA, TABLES, type Schema } from '../src/migrations.ts';
import { openDatabase } from '../src/schema.ts';

const root = mkdtempSync(join(tmpdir(), 'task-scheduler-sqlite-schema-'));
const opened: { close(): void }[] = [];
afterAll(() => {
    for (const store of opened) store.close();
    rmSync(root, { recursive: true, force: true });
});
let files = 0;
const freshPath = () => join(root, `schema-${++files}.db`);
const open = (path: string) => {
    const store = new SqliteStore({ path, flush: false });
    opened.push(store);
    return store;
};
/** Runs `body` on a plain connection, as the `sqlite3` shell or another process would. */
function raw<T>(path: string, body: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(path);
    try {
        return body(db);
    } finally {
        db.close();
    }
}
const invalid = (message: string) => expect.objectContaining({ code: ErrorCode.STORE_INVALID, message: expect.stringContaining(message) });
const T0 = Date.UTC(2026, 0, 1);
const as = (owner: string, now = T0) => ({ owner, now, expiresAfterMs: 30_000 });

/** A made-up second version: a new table and a new column. */
const V2: Schema = {
    migrations: [
        ...SCHEMA.migrations,
        `CREATE TABLE task_scheduler_notes (id INTEGER PRIMARY KEY); ALTER TABLE ${TABLES.runs} ADD COLUMN note TEXT DEFAULT 'none';`
    ],
    tables: [...SCHEMA.tables, 'task_scheduler_notes']
};
const migrate = (path: string, schema: Schema) => openDatabase(path, { flush: false, shared: false }, schema).db.close();
const version = (path: string) =>
    raw(path, db => db.prepare(`SELECT value FROM ${TABLES.meta} WHERE key = 'schema_version'`).get()?.value);

describe('the SQLite schema', () => {
    it('is version 1, with every table in place', () => {
        const path = freshPath();
        open(path).claim(as('a'));
        expect(version(path)).toBe('1');
        expect(raw(path, db => db.prepare(`SELECT owner, renewed_ms, expires_ms FROM ${TABLES.lease}`).get())).toEqual(
            expect.objectContaining({ owner: 'a', renewed_ms: T0, expires_ms: 30_000 })
        );
    });

    it('migrates an older database in place, keeping its data, while an open older store keeps working', () => {
        const path = freshPath();
        const old = open(path);
        old.claim(as('a'));
        old.saveTasks(as('a'), [{ name: 'x', state: 1 }], []);
        migrate(path, V2);
        expect(version(path)).toBe('2');
        old.saveTasks(as('a'), [{ name: 'y', state: 2 }], []);
        old.recordRun({ id: 'r', task: 'x', trigger: 'manual', attempt: 1, scheduledFor: 'x', startedAt: 'x' });
        expect(raw(path, db => db.prepare(`SELECT name FROM ${TABLES.tasks} ORDER BY name`).all().map(row => row.name))).toEqual(['x', 'y']);
        expect(raw(path, db => db.prepare(`SELECT note FROM ${TABLES.runs}`).get()?.note)).toBe('none');
        migrate(path, V2); // the current version: nothing to do
        expect(() => open(path).claim(as('b'))).toThrow(invalid('was written by a newer version of the store (schema version 2; this one reads 1)'));
    });

    it('creates a new database by running every migration', () => {
        const path = freshPath();
        migrate(path, V2);
        expect(version(path)).toBe('2');
    });

    it('changes nothing when a migration fails', () => {
        const path = freshPath();
        open(path).claim(as('a'));
        const broken = { ...V2, migrations: [...V2.migrations, 'CREATE TABLE task_scheduler_more (id INTEGER); INSERT INTO nowhere VALUES (1);'] };
        expect(() => migrate(path, broken)).toThrow(/nowhere/);
        expect(version(path)).toBe('1');
        expect(raw(path, db => db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('task_scheduler_notes', 'task_scheduler_more')").get()?.n)).toBe(0);
    });

    it('fails with STORE_INVALID, naming it, when a table is missing', () => {
        const path = freshPath();
        const store = open(path);
        store.claim(as('a'));
        store.close();
        raw(path, db => db.exec(`DROP TABLE ${TABLES.lease}`));
        expect(() => open(path).claim(as('a'))).toThrow(invalid("is missing the scheduler's table task_scheduler_lease; restore it from a backup"));
    });
});

describe('SqliteStore: a lease row it did not expect', () => {
    it.each([['missing', null], ['over an hour', 1e12]])("goes by the request's expiry when the stored one is %s", (_case, expires) => {
        const path = freshPath();
        open(path).claim(as('a'));
        raw(path, db => db.prepare(`UPDATE ${TABLES.lease} SET expires_ms = ?`).run(expires));
        expect(() => open(path).claim(as('b', T0 + 29_999))).toThrow(expect.objectContaining({ code: ErrorCode.STORE_LOCKED }));
        open(path).claim(as('b', T0 + 30_000));
    });
});

describe('SqliteStore: rows that hold no run record', () => {
    const run = (id: string): RunRecord => ({ id, task: 't', trigger: 'manual', attempt: 1, scheduledFor: 'x', startedAt: '2026-01-01T00:00:00.000Z' });
    /** Runs r1 to r`count`, with the rows of `bad` damaged. */
    const damaged = (count: number, bad: (seq: number) => boolean) => {
        const path = freshPath();
        const store = open(path);
        for (let n = 1; n <= count; n++) store.recordRun(run(`r${n}`));
        raw(path, db => {
            const damage = db.prepare(`UPDATE ${TABLES.runs} SET record = ? WHERE seq = ?`);
            for (let n = 1; n <= count; n++) if (bad(n)) damage.run(['{ not json', 'null', '{"id":1}'][n % 3] ?? '', n);
        });
        return store;
    };
    const pages = (store: SqliteStore, limit: number) => {
        const all: string[][] = [];
        let cursor: string | undefined;
        do {
            const page = store.listRuns({ limit, ...(cursor === undefined ? {} : { cursor }) });
            all.push(page.runs.map(record => record.id));
            cursor = page.next;
        } while (cursor !== undefined && all.length < 50);
        return all;
    };

    it('skips them and fills the page from older rows, with working cursors', () => {
        expect(pages(damaged(9, seq => seq % 2 === 0), 2)).toEqual([['r9', 'r7'], ['r5', 'r3'], ['r1']]);
    });

    it('skips more damaged rows in a row than fit in a page', () => {
        expect(pages(damaged(20, seq => seq > 3 && seq < 19), 2)).toEqual([['r20', 'r19'], ['r3', 'r2'], ['r1']]);
    });

    it('gives one empty page when every row is damaged', () => {
        expect(pages(damaged(7, () => true), 2)).toEqual([[]]);
    });
});
