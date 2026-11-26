import type { RunQuery, RunRecord } from '../run/types.ts';

/**
 * Where run history goes. Methods may be async; errors are reported as `scheduler:error`
 * and never stop scheduling. The default is an in-memory store.
 * (Persisting task state across restarts comes later; this interface will grow then.)
 */
export interface Store {
    /** Called once per finished run. */
    recordRun(run: RunRecord): void | Promise<void>;
    /** Finished runs matching the query, newest first. */
    listRuns(query: RunQuery): RunRecord[] | Promise<RunRecord[]>;
}
