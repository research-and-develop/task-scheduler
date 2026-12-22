# @research-and-develop/task-scheduler-store-sqlite

A SQLite state store for [`@research-and-develop/task-scheduler`](https://www.npmjs.com/package/@research-and-develop/task-scheduler):
task state, the lease and run history in one database file, on Node's built-in `node:sqlite`. No dependencies.

```sh
npm install @research-and-develop/task-scheduler @research-and-develop/task-scheduler-store-sqlite
```

Node.js 24 or newer, and `@research-and-develop/task-scheduler` 0.2.x.

```ts
import { createScheduler } from '@research-and-develop/task-scheduler';
import { SqliteStore } from '@research-and-develop/task-scheduler-store-sqlite';

const store = new SqliteStore({ path: './data/scheduler.db' });
const scheduler = createScheduler({ store });
scheduler.add({ name: 'report', schedule: { hours: 7 }, catchUp: 'once', action: sendReport });
await scheduler.start();

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        scheduler
            .stop()
            .finally(() => store.close()) // the scheduler never closes a store
            .then(
                () => process.exit(0),
                error => {
                    console.error(error);
                    process.exit(1);
                }
            );
    });
}
```

Always call `stop()` before the process ends, in scripts too: without it, the next start waits up to 30 s for the lease
to expire.

With a state store, pauses, run counts and `times`, failure streaks, last runs and `every` countdowns survive a
restart, and runs missed while the service was down are made up (`catchUp: 'once'`) or reported. How all of that
works is in
[docs/core/persistence.md](https://github.com/research-and-develop/task-scheduler/blob/master/docs/core/persistence.md).

## Options

```ts
new SqliteStore({
    path: './data/scheduler.db', // created with its directory if missing; ':memory:' (gone at close()) for tests
    historyLimit: 1000,          // finished runs kept per task (default 1000)
    flush: true,                 // flush every save to disk (default); false for tests and data you can lose
    shared: false                // true to keep the scheduler's tables in a database that has others (below)
});
```

- `store.path`: the database file, resolved.
- `store.close()`: closes the connection. Safe to call twice; using the store again reopens it.

## In your application's database

Every table the store creates starts with `task_scheduler_` (`task_scheduler_tasks`, `task_scheduler_runs`,
`task_scheduler_lease`, `task_scheduler_meta`). By default the store wants a file of its own and refuses one that
holds other tables, so it can't be pointed at the wrong file by mistake. To keep the scheduler's tables in your
application's database, say so:

```ts
const store = new SqliteStore({ path: './data/app.db', shared: true });
```

The store opens its own connection, touches only its own tables, and keeps its schema version in
`task_scheduler_meta`, so `PRAGMA user_version` stays yours for your migrations. It does leave the journal mode as
your application set it:
- **Use WAL if you can** (`PRAGMA journal_mode = WAL`, once; the setting stays in the file). Without it, a write by
  your application blocks the scheduler's reads and the other way round, and every commit of the store is flushed
  (`flush: false` then has no effect), because outside WAL an unflushed commit can corrupt the file in a power cut.
- **Keep your write transactions short.** The store waits up to 250 ms for one to finish, then fails that call; a
  failed renewal or save is reported through `scheduler:error` and tried again, but a failed history record is lost.
  The wait blocks the event loop, for up to about 0.35 s per call.
- **Back up and reset the file as your application's.** Resetting the scheduler means deleting its rows, not the
  file.
- **A new version of this package may change its own tables** (add a column or a table) when it first opens the
  database, inside your file. It never touches yours.

## Why SQLite

The core package's `FileStore` needs nothing extra and suits a single small service. `SqliteStore` is the one for
production:
- **No gap in the lease check.** Every claim, renewal and save checks the lease in the same transaction as its write,
  so a scheduler that lost the store (another one took over) can't save anything.
- **Readers don't get in the way.** The database runs in WAL mode: a backup or the `sqlite3` shell can read it while
  the scheduler runs, and neither blocks the other.
- **History is indexed**, so `history()` filters and pages through thousands of runs cheaply.

## Operating

- **Back up** with `sqlite3 scheduler.db ".backup copy.db"` or `VACUUM INTO 'copy.db'`. Don't copy the `.db` file on
  its own: recent changes may still be in `scheduler.db-wal`.
- **Keep the file on a local disk.** SQLite's locking is unreliable on network file systems, and on Docker Desktop
  bind mounts from Windows or macOS; use a named volume.
- **A reader that stays open for long** (a shell left open) holds back checkpoints, so the `-wal` file grows until it
  closes. It is capped at 64 MB once checkpoints can run again.
- **Saves are flushed to disk** (`synchronous = FULL`), so a save survives a power cut. Lease renewals and history
  records aren't, which in WAL mode can lose the last few of them in a power cut but never corrupts the file. On macOS,
  SQLite's flush leaves data in the disk's own cache, so there a power cut can lose the last saves too.
- **Errors:** a file that isn't a SQLite database, one written by a newer version of this package, one with some of
  the store's tables missing, or a database that holds other tables (without `shared: true`) makes `start()` reject
  with `STORE_INVALID`. Anything else, including a database another connection is writing, is `INTERNAL`, reported
  through `scheduler:error` and tried again. A damaged history row is skipped.
- **Upgrades** change the database in place, in one transaction, the first time the new version opens it. During a
  rolling deploy, a process of the older version that has it open keeps working; one started afterwards is refused
  with `STORE_INVALID`.
- **Resetting:** with the scheduler stopped, `DELETE FROM task_scheduler_tasks WHERE name = 'report'` resets one
  task. Deleting the file (with its `-wal` and `-shm`) resets everything; in a shared database, drop the
  `task_scheduler_` tables instead. Everything else about the tables is internal and may change between versions.

## Versions

This package follows core's minor version: 0.1.x works with core 0.2.x. A core release that changes the `Store`
interface comes with a release of this package.

## License

ISC
