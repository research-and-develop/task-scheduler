import type { StoreQuery } from '../run/query.ts';
import type { RunRecord } from '../run/types.ts';

/** One page of a store's runs. `next` is there only when older matching runs exist. */
export interface StorePage {
    readonly runs: RunRecord[];
    readonly next?: string;
}

/**
 * Where run history goes. Methods may be async; errors are reported as `scheduler:error`
 * and never stop scheduling. The default is an in-memory store.
 * (Persisting task state across restarts comes later; this interface will grow then.)
 */
export interface Store {
    /** Called once per finished run. Each record gets an increasing sequence number in the order recorded. */
    recordRun(run: RunRecord): void | Promise<void>;
    /**
     * Finished runs matching the query, newest recorded first, at most `query.limit`.
     *
     * Paging is by sequence (keyset): `next` is an opaque cursor the store makes and reads back, meaning
     * "the matching runs recorded before this point". It is present only when such runs exist. A cursor the
     * store can't read throws a `TaskSchedulerError` with code INVALID_ARGUMENT.
     */
    listRuns(query: StoreQuery): StorePage | Promise<StorePage>;
}
