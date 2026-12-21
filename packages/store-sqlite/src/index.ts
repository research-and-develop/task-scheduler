/**
 * A SQLite state store for `@research-and-develop/task-scheduler`, on `node:sqlite` (Node 24 or newer):
 *
 * ```ts
 * import { createScheduler } from '@research-and-develop/task-scheduler';
 * import { SqliteStore } from '@research-and-develop/task-scheduler-store-sqlite';
 *
 * const store = new SqliteStore({ path: './data/scheduler.db' });
 * const scheduler = createScheduler({ store });
 * // on shutdown: await scheduler.stop(); store.close();
 * ```
 */
export { SqliteStore } from './sqlite-store.ts';
export type { SqliteStoreOptions } from './sqlite-store.ts';
