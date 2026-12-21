// Type-level checks of the public API: compiled by `npm run typecheck`, never run.
import { createScheduler, type Store } from '@research-and-develop/task-scheduler';
import { SqliteStore, type SqliteStoreOptions } from '../../src/index.ts';

const options: SqliteStoreOptions = { path: './data/scheduler.db', historyLimit: 500, flush: false, shared: true };
const store = new SqliteStore(options);
const asStore: Store = store;
void asStore;
createScheduler({ store });
const path: string = store.path;
void path;
store.close();
// @ts-expect-error: a SqliteStore needs a path
new SqliteStore({ historyLimit: 5 });
// @ts-expect-error: flush is a boolean
new SqliteStore({ path: 'x.db', flush: 'yes' });
// @ts-expect-error: shared is a boolean
new SqliteStore({ path: 'x.db', shared: 1 });
