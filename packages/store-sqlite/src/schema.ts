import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { invalidDatabase } from './errors.ts';

/** The schema this store reads and writes, kept in `PRAGMA user_version`. */
export const SCHEMA_VERSION = 1;
/** How long a call waits for another connection's write. The wait blocks the event loop, so it stays short. */
const BUSY_TIMEOUT_MS = 250;
const JOURNAL_SIZE_LIMIT = 64 * 1024 * 1024;

const SCHEMA_V1 = `
CREATE TABLE runs (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    task TEXT NOT NULL,
    outcome TEXT,
    trigger TEXT,
    started_ms INTEGER,
    record TEXT NOT NULL
);
CREATE INDEX runs_task_seq ON runs (task, seq);
CREATE INDEX runs_started ON runs (started_ms);
CREATE TABLE tasks (
    name TEXT PRIMARY KEY,
    state TEXT NOT NULL
);
CREATE TABLE lease (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    owner TEXT,
    host TEXT,
    pid INTEGER,
    renewed_ms INTEGER,
    saved_ms INTEGER
);
PRAGMA user_version = ${SCHEMA_VERSION};
`;

/**
 * Opens the database, creating its directory and schema if needed:
 * - WAL, so readers (a backup, the `sqlite3` shell) never block the scheduler and it never blocks them;
 * - `synchronous = FULL` with `flush`, so a committed save survives a power cut; `NORMAL` without, which in WAL
 *   mode can lose the last commits in a power cut but never corrupts the file.
 */
export function openDatabase(path: string, flush: boolean): DatabaseSync {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS });
    try {
        db.exec(
            `PRAGMA journal_mode = WAL; PRAGMA synchronous = ${flush ? 'FULL' : 'NORMAL'}; PRAGMA journal_size_limit = ${JOURNAL_SIZE_LIMIT};`
        );
        setUp(db, path);
        return db;
    } catch (error) {
        db.close();
        throw error;
    }
}

const userVersion = (db: DatabaseSync) => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;

/**
 * Creates the schema in a new database, inside BEGIN IMMEDIATE so two processes opening a new file together
 * can't both create it. Refuses a database a newer version wrote, or one that holds other tables.
 */
function setUp(db: DatabaseSync, path: string): void {
    if (userVersion(db) === SCHEMA_VERSION) return;
    db.exec('BEGIN IMMEDIATE');
    try {
        const version = userVersion(db);
        if (version > SCHEMA_VERSION) {
            throw invalidDatabase(
                path,
                `was written by a newer version of the store (schema version ${version}; this one reads ${SCHEMA_VERSION})`,
                'upgrade @research-and-develop/task-scheduler-store-sqlite to use it, or move it aside to start fresh (with the scheduler stopped)'
            );
        }
        if (version === 0) {
            const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
            if (tables.length > 0) {
                const names = tables.map(row => String(row.name)).join(', ');
                throw invalidDatabase(path, `isn't a task-scheduler store (it has other tables: ${names})`, 'give the store a file of its own');
            }
            db.exec(SCHEMA_V1);
        }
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
