import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { invalidDatabase } from './errors.ts';

/** The schema this store reads and writes, kept in its own meta table (`PRAGMA user_version` is the application's). */
export const SCHEMA_VERSION = 1;
/** Every table and index the store creates starts with this, so it can share a database with an application's tables. */
export const PREFIX = 'task_scheduler_';
/** The store's tables, for its queries. */
export const TABLES = {
    meta: `${PREFIX}meta`,
    runs: `${PREFIX}runs`,
    tasks: `${PREFIX}tasks`,
    lease: `${PREFIX}lease`
} as const;
/** How long a call waits for another connection's write. The wait blocks the event loop, so it stays short. */
const BUSY_TIMEOUT_MS = 250;
const JOURNAL_SIZE_LIMIT = 64 * 1024 * 1024;

const SCHEMA_V1 = `
CREATE TABLE ${TABLES.meta} (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE ${TABLES.runs} (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    task TEXT NOT NULL,
    outcome TEXT,
    trigger TEXT,
    started_ms INTEGER,
    record TEXT NOT NULL
);
CREATE INDEX ${TABLES.runs}_task_seq ON ${TABLES.runs} (task, seq);
CREATE INDEX ${TABLES.runs}_started ON ${TABLES.runs} (started_ms);
CREATE TABLE ${TABLES.tasks} (
    name TEXT PRIMARY KEY,
    state TEXT NOT NULL
);
CREATE TABLE ${TABLES.lease} (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    owner TEXT,
    host TEXT,
    pid INTEGER,
    renewed_ms INTEGER,
    saved_ms INTEGER
);
INSERT INTO ${TABLES.meta} (key, value) VALUES ('schema_version', '${SCHEMA_VERSION}');
`;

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
 */
export function openDatabase(path: string, options: { flush: boolean; shared: boolean }): OpenedDatabase {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS });
    try {
        if (!options.shared) db.exec('PRAGMA journal_mode = WAL');
        // Read back: setting WAL fails silently while another connection is using the file.
        const mode = (db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode;
        const wal = mode.toLowerCase() === 'wal';
        db.exec(`PRAGMA synchronous = ${options.flush || !wal ? 'FULL' : 'NORMAL'}; PRAGMA journal_size_limit = ${JOURNAL_SIZE_LIMIT};`);
        setUp(db, path, options.shared);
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

function check(found: Found, path: string, shared: boolean): void {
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
    if (found.version !== undefined && found.version > SCHEMA_VERSION) {
        throw invalidDatabase(
            path,
            `was written by a newer version of the store (schema version ${found.version}; this one reads ${SCHEMA_VERSION})`,
            'upgrade @research-and-develop/task-scheduler-store-sqlite to use it, or move it aside to start fresh (with the scheduler stopped)'
        );
    }
}

/**
 * Checks the database and creates the store's tables in a new one, inside BEGIN IMMEDIATE so two processes opening
 * it together can't both create them. Refuses a database a newer version wrote, and, unless `shared`, one that
 * holds other tables.
 */
function setUp(db: DatabaseSync, path: string, shared: boolean): void {
    const found = inspect(db);
    check(found, path, shared);
    if (found.version === SCHEMA_VERSION) return;
    db.exec('BEGIN IMMEDIATE');
    try {
        const now = inspect(db);
        check(now, path, shared);
        if (now.version === undefined) db.exec(SCHEMA_V1);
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
