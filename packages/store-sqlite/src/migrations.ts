/** Every table and index the store creates starts with this, so it can share a database with an application's tables. */
export const PREFIX = 'task_scheduler_';
/** The store's tables, for its queries. */
export const TABLES = {
    meta: `${PREFIX}meta`,
    runs: `${PREFIX}runs`,
    tasks: `${PREFIX}tasks`,
    lease: `${PREFIX}lease`
} as const;

/** A database schema: how to build it, and what must be there afterwards. Its version is the number of migrations. */
export interface Schema {
    /** `migrations[n]` is SQL that moves version n to n + 1; the first one creates the tables. */
    readonly migrations: readonly string[];
    /** Tables that must exist in the current version. */
    readonly tables: readonly string[];
}

/** Version 1: the first release. */
const CREATE = `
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
    expires_ms INTEGER,
    saved_ms INTEGER
);
`;

/**
 * The schema this store reads and writes. To change it, append a migration; never edit a released one.
 * - Only add (a table, an index, a column that is nullable or has a default): during a rolling deploy, a process
 *   of the older version still writes to the database after a newer one migrated it.
 * - Never rename `task_scheduler_tasks` or its `name` column: deleting a row there is how the docs say to reset
 *   a task. Every other name is internal.
 */
export const SCHEMA: Schema = { migrations: [CREATE], tables: Object.values(TABLES) };
