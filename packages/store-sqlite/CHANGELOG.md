# Changelog

## 0.1.0 (2026-12-21)

The first release: a state store for `@research-and-develop/task-scheduler` 0.2.x, on `node:sqlite` (Node 24 or
newer), with no dependencies.

- `new SqliteStore({ path, historyLimit, flush, shared })`: task state, the lease and run history in one database
  file, in WAL mode. `close()` closes the connection; the next use reopens it.
- Every table starts with `task_scheduler_`, and the schema version is kept in `task_scheduler_meta`, not
  `PRAGMA user_version`. `shared: true` keeps these tables in an application's database, next to its own, and
  leaves its journal mode alone.
- Every claim, renewal and save checks the lease in the same transaction as its write.
- History keeps the last `historyLimit` runs per task (default 1000), indexed by task and start time.
- Saves are flushed to disk (`synchronous = FULL`); lease renewals and history records aren't. `flush: false` skips
  flushing for every write, for tests. `':memory:'` keeps everything in memory.
- A file that isn't a SQLite database, a newer schema, a database with some of the store's tables missing, or one with
  other tables (without `shared: true`) is `STORE_INVALID`. A damaged history row is skipped. A task state that JSON
  can't hold is `INVALID_ARGUMENT`, naming the task.
- Later versions change the schema in place, in one transaction, when they first open the database.
