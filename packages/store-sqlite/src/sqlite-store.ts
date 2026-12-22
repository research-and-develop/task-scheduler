import { hostname } from 'node:os';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
    LeaseRequest,
    RunRecord,
    Store,
    StoreClaim,
    StoredTask,
    StorePage,
    StoreQuery
} from '@research-and-develop/task-scheduler';
import { toStoreError, unsavableState } from './errors.ts';
import { insertRun, selectRuns } from './history.ts';
import { lockedError, mayClaim, type Lease } from './lease.ts';
import { TABLES } from './migrations.ts';
import { openDatabase, rollback, type OpenedDatabase } from './schema.ts';

export interface SqliteStoreOptions {
    /** The database file, created with its directory if missing. `':memory:'` keeps everything in memory. */
    path: string;
    /** How many finished runs to keep per task. Default 1000. */
    historyLimit?: number;
    /**
     * Flush every commit to disk (`synchronous = FULL`), default true. `false` (`NORMAL`) is faster, for tests
     * and data you can lose: a power cut can lose the last commits, but never corrupts the database.
     */
    flush?: boolean;
    /**
     * The database also holds other tables, such as an application's own. Default false: the store wants a file of
     * its own, refuses one with other tables, and switches it to WAL. With true it keeps to its `task_scheduler_*`
     * tables and leaves the journal mode as the application set it; in WAL mode readers and writers don't block
     * each other, so set `PRAGMA journal_mode = WAL` once in the application if you can.
     */
    shared?: boolean;
}

interface LeaseRow {
    owner: string | null;
    renewed_ms: number | null;
    expires_ms: number | null;
    saved_ms: number | null;
}

/**
 * Keeps task state, the lease and run history in one SQLite database, through `node:sqlite`. One scheduler at a
 * time holds it: every claim, renewal and save checks the lease in the same transaction as its write, so a
 * scheduler that lost the store can't save anything. Other processes may read the database meanwhile (WAL).
 * Its tables all start with `task_scheduler_`; with `shared: true` they can live in an application's database.
 *
 * The connection opens at first use. Call `close()` after `scheduler.stop()`; the scheduler never closes a store.
 */
export class SqliteStore implements Store {
    readonly #path: string;
    readonly #historyLimit: number;
    readonly #flush: boolean;
    readonly #shared: boolean;
    #open: OpenedDatabase | undefined;

    constructor(options: SqliteStoreOptions) {
        if (typeof options?.path !== 'string' || options.path === '') {
            throw new TypeError('SqliteStore needs a file: new SqliteStore({ path: "./data/scheduler.db" })');
        }
        const limit = options.historyLimit ?? 1000;
        if (!Number.isInteger(limit) || limit < 0) {
            throw new RangeError(`historyLimit must be a whole number of at least 0, got ${limit}`);
        }
        this.#path = options.path === ':memory:' ? ':memory:' : resolve(options.path);
        this.#historyLimit = limit;
        this.#flush = options.flush ?? true;
        this.#shared = options.shared ?? false;
    }

    /** The database file, resolved. */
    get path(): string {
        return this.#path;
    }

    recordRun(run: RunRecord): void {
        if (this.#historyLimit === 0) return;
        this.#transaction('record a run in', db => insertRun(db, run, this.#historyLimit), { flush: false });
    }

    listRuns(query: StoreQuery): StorePage {
        return this.#use('read runs from', db => selectRuns(db, query));
    }

    /**
     * Takes the lease if it's free, expired or already `request.owner`'s, and returns the stored tasks. Fails
     * with STORE_LOCKED while another owner's lease is live, and STORE_INVALID for a file that isn't a store.
     */
    claim(request: LeaseRequest): StoreClaim {
        return this.#transaction('claim', db => {
            const row = leaseRow(db);
            const lease = toLease(row);
            if (!mayClaim(lease, request)) throw lockedError(lease, request, this.#path);
            db.prepare(
                `INSERT INTO ${TABLES.lease} (id, owner, host, pid, renewed_ms, expires_ms) VALUES (1, ?, ?, ?, ?, ?)
                 ON CONFLICT (id) DO UPDATE SET owner = excluded.owner, host = excluded.host, pid = excluded.pid,
                 renewed_ms = excluded.renewed_ms, expires_ms = excluded.expires_ms`
            ).run(request.owner, hostname(), process.pid, request.now, request.expiresAfterMs);
            const rows = db.prepare(`SELECT name, state FROM ${TABLES.tasks} ORDER BY name`).all() as { name: string; state: string }[];
            // `release` clears the owner, so one that's still there belonged to a holder that crashed or was killed.
            const tookOver = lease !== undefined && lease.owner !== request.owner;
            return {
                tasks: rows.map((row): StoredTask => ({ name: row.name, state: parseState(row.state) })),
                location: this.#path,
                ...(row?.saved_ms == null ? {} : { lastSavedAt: row.saved_ms }),
                ...(tookOver ? { tookOverFrom: { owner: lease.owner, renewedAt: lease.renewedAt } } : {})
            };
        });
    }

    renew(request: LeaseRequest): void {
        this.#transaction(
            'renew the lease in',
            db => {
                this.#held(db, request);
                db.prepare(`UPDATE ${TABLES.lease} SET renewed_ms = ?, expires_ms = ? WHERE id = 1`).run(request.now, request.expiresAfterMs);
            },
            { flush: false }
        );
    }

    /** Deletes `remove`, then writes `put` (so a name in both is kept), in one transaction that checks the lease. */
    saveTasks(request: LeaseRequest, put: readonly StoredTask[], remove: readonly string[]): void {
        // Serialize everything first, so a value that can't be saved changes nothing.
        const encoded = put.map(task => [task.name, encodeState(task)] as const);
        this.#transaction('save tasks to', db => {
            this.#held(db, request);
            const deleteTask = db.prepare(`DELETE FROM ${TABLES.tasks} WHERE name = ?`);
            for (const name of remove) deleteTask.run(name);
            const upsert = db.prepare(
                `INSERT INTO ${TABLES.tasks} (name, state) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET state = excluded.state`
            );
            for (const [name, json] of encoded) upsert.run(name, json ?? 'null');
            db.prepare(`UPDATE ${TABLES.lease} SET saved_ms = ? WHERE id = 1`).run(request.now);
        });
    }

    /** Clears the lease if `owner` holds it, so the next start claims the store at once. */
    release(owner: string): void {
        this.#transaction('release the lease in', db => {
            db.prepare(`UPDATE ${TABLES.lease} SET owner = NULL, host = NULL, pid = NULL WHERE id = 1 AND owner = ?`).run(owner);
        });
    }

    /** Closes the connection. Safe to call more than once; using the store again reopens it. */
    close(): void {
        const db = this.#open?.db;
        this.#open = undefined;
        if (db?.isOpen) db.close();
    }

    /** STORE_LOCKED unless `request.owner` holds the lease. */
    #held(db: DatabaseSync, request: LeaseRequest): void {
        const lease = toLease(leaseRow(db));
        if (lease?.owner !== request.owner) throw lockedError(lease, request, this.#path);
    }

    #use<T>(action: string, body: (db: DatabaseSync, wal: boolean) => T): T {
        try {
            this.#open ??= openDatabase(this.#path, { flush: this.#flush, shared: this.#shared });
            return body(this.#open.db, this.#open.wal);
        } catch (error) {
            throw toStoreError(error, this.#path, action);
        }
    }

    /**
     * Runs `body` in BEGIN IMMEDIATE … COMMIT, rolling back if it throws. `flush: false` commits without a flush
     * (`synchronous = NORMAL`), for writes a power cut may lose: a renewal (the lease then just looks older) or a
     * history record. In WAL mode that never corrupts the database, and the next flushed commit flushes it too.
     * Outside WAL mode (a shared database) every commit is flushed.
     */
    #transaction<T>(action: string, body: (db: DatabaseSync) => T, options = { flush: true }): T {
        return this.#use(action, (db, wal) => {
            const lighter = this.#flush && !options.flush && wal;
            if (lighter) db.exec('PRAGMA synchronous = NORMAL');
            try {
                db.exec('BEGIN IMMEDIATE');
                try {
                    const result = body(db);
                    db.exec('COMMIT');
                    return result;
                } catch (error) {
                    rollback(db);
                    throw error;
                }
            } finally {
                if (lighter) db.exec('PRAGMA synchronous = FULL');
            }
        });
    }
}

const leaseRow = (db: DatabaseSync) =>
    db.prepare(`SELECT owner, renewed_ms, expires_ms, saved_ms FROM ${TABLES.lease} WHERE id = 1`).get() as LeaseRow | undefined;

function toLease(row: LeaseRow | undefined): Lease | undefined {
    if (row?.owner == null) return undefined;
    return { owner: row.owner, renewedAt: row.renewed_ms ?? 0, ...(row.expires_ms === null ? {} : { expiresAfterMs: row.expires_ms }) };
}

/** A task's state as JSON text; INVALID_ARGUMENT, naming the task, for one JSON can't hold. */
function encodeState({ name, state }: StoredTask): string | undefined {
    try {
        return JSON.stringify(state) as string | undefined;
    } catch (error) {
        throw unsavableState(name, error);
    }
}

/** A stored state as JSON; text that isn't JSON goes to the scheduler as is, which resets only that task. */
function parseState(text: string): unknown {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return text;
    }
}
