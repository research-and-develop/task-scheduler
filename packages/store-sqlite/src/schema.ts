import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { invalidDatabase } from './errors.ts';
import { PREFIX, SCHEMA, TABLES, type Schema } from './migrations.ts';

/** How long a call waits for another connection's write. The wait blocks the event loop, so it stays short. */
const BUSY_TIMEOUT_MS = 250;
const JOURNAL_SIZE_LIMIT = 64 * 1024 * 1024;

export interface OpenedDatabase {
    db: DatabaseSync;
    /** The database is in WAL mode, where a commit without a flush can be lost in a power cut but never corrupts it. */
    wal: boolean;
}

/**
 * Opens the database, creating its directory and the store's tables if needed.
 * - A database of its own is switched to WAL, so readers (a backup, the `sqlite3` shell) never block the scheduler
 *   and it never blocks them. A `shared` one keeps the journal mode its application chose: WAL is persistent, and
 *   changing it is the application's call.
 * - `synchronous = FULL` with `flush`, so a committed save survives a power cut. `NORMAL` without, but only in
 *   WAL mode: in the other modes an unflushed commit can corrupt the file in a power cut, and in a shared database
 *   that file holds the application's data too.
 * `schema` is there for tests of migrations.
 */
export function openDatabase(path: string, options: { flush: boolean; shared: boolean }, schema: Schema = SCHEMA): OpenedDatabase {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS });
    try {
        if (!options.shared) db.exec('PRAGMA journal_mode = WAL');
        // Read back: setting WAL fails silently while another connection is using the file.
        const mode = (db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode;
        const wal = mode.toLowerCase() === 'wal';
        db.exec(`PRAGMA synchronous = ${options.flush || !wal ? 'FULL' : 'NORMAL'}; PRAGMA journal_size_limit = ${JOURNAL_SIZE_LIMIT};`);
        setUp(db, path, options.shared, schema);
        return { db, wal };
    } catch (error) {
        db.close();
        throw error;
    }
}

interface Found {
    /** undefined when there's no readable schema version. */
    version: number | undefined;
    ours: string[];
    others: string[];
}

function inspect(db: DatabaseSync): Found {
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
        .map(row => String(row.name))
        .filter(name => !name.startsWith('sqlite_'))
        .sort();
    const ours = names.filter(name => name.startsWith(PREFIX));
    const others = names.filter(name => !name.startsWith(PREFIX));
    if (!ours.includes(TABLES.meta)) return { version: undefined, ours, others };
    const row = db.prepare(`SELECT value FROM ${TABLES.meta} WHERE key = 'schema_version'`).get() as { value: unknown } | undefined;
    const version = Number(row?.value);
    return { version: Number.isInteger(version) && version > 0 ? version : undefined, ours, others };
}

/** Refuses a database this store can't use as it stands, or migrate. */
function check(found: Found, path: string, shared: boolean, schema: Schema): void {
    if (!shared && found.others.length > 0) {
        throw invalidDatabase(
            path,
            `holds other tables (${found.others.join(', ')})`,
            "pass shared: true to keep the scheduler's tables alongside them, or give the store a file of its own"
        );
    }
    if (found.version === undefined && found.ours.length > 0) {
        throw invalidDatabase(path, `has task-scheduler tables (${found.ours.join(', ')}) but no schema version in ${TABLES.meta}`);
    }
    if (found.version !== undefined && found.version > schema.migrations.length) {
        throw invalidDatabase(
            path,
            `was written by a newer version of the store (schema version ${found.version}; this one reads ${schema.migrations.length})`,
            'upgrade @research-and-develop/task-scheduler-store-sqlite to use it, or move it aside to start fresh (with the scheduler stopped)'
        );
    }
}

/** Every table of the current version must be there: a missing one would fail much later, in the middle of a run. */
function checkTables(found: Found, path: string, schema: Schema): void {
    const missing = schema.tables.filter(table => !found.ours.includes(table));
    if (missing.length > 0) {
        throw invalidDatabase(
            path,
            `is missing the scheduler's ${missing.length === 1 ? 'table' : 'tables'} ${missing.join(', ')}`,
            `restore it from a backup, or drop its other ${PREFIX}* tables to start fresh (with the scheduler stopped)`
        );
    }
}

/**
 * Checks the database, creates the store's tables in a new one and migrates an older one, inside BEGIN IMMEDIATE
 * so two processes opening it together can't both do it, and a migration that fails changes nothing. Refuses a
 * database a newer version wrote, one with tables missing and, unless `shared`, one that holds other tables.
 */
function setUp(db: DatabaseSync, path: string, shared: boolean, schema: Schema): void {
    const version = schema.migrations.length;
    const found = inspect(db);
    check(found, path, shared, schema);
    if (found.version === version) {
        checkTables(found, path, schema);
        return;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
        const now = inspect(db);
        check(now, path, shared, schema);
        for (const migration of schema.migrations.slice(now.version ?? 0)) db.exec(migration);
        db.prepare(
            `INSERT INTO ${TABLES.meta} (key, value) VALUES ('schema_version', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`
        ).run(String(version));
        checkTables(inspect(db), path, schema);
        db.exec('COMMIT');
    } catch (error) {
        rollback(db);
        throw error;
    }
}

/** Ends a failed transaction. If that fails too, the first error is the one worth reporting. */
export function rollback(db: DatabaseSync): void {
    try {
        db.exec('ROLLBACK');
    } catch {
        // no transaction was open, or the connection is gone
    }
}
