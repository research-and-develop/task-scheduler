import type { StoreQuery } from '../run/query.ts';
import type { RunRecord } from '../run/types.ts';
import { parseHistoryLimit, RunIndex } from './run-index.ts';
import type { Store, StorePage } from './store.ts';

export interface MemoryStoreOptions {
    /** How many finished runs to keep per task. Default 100. */
    historyLimit?: number;
}

/** Keeps the most recent runs of each task in memory. Lost when the process exits. */
export class MemoryStore implements Store {
    readonly #index: RunIndex;
    #seq = 0;

    constructor(options: MemoryStoreOptions = {}) {
        this.#index = new RunIndex(parseHistoryLimit(options.historyLimit), 'm');
    }

    recordRun(run: RunRecord): void {
        this.#index.add(run, this.#seq++);
    }

    /**
     * Pages newest first by sequence number. A cursor pointing at runs that `historyLimit` has evicted
     * still works: it means "older than that".
     */
    listRuns(query: StoreQuery): StorePage {
        return this.#index.list(query);
    }
}
