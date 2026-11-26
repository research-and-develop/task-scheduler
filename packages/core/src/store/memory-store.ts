import type { RunQuery, RunRecord } from '../run/types.ts';
import type { Store } from './store.ts';

export interface MemoryStoreOptions {
    /** How many finished runs to keep per task. Default 100. */
    historyLimit?: number;
}

const DEFAULT_QUERY_LIMIT = 100;

interface Entry {
    readonly run: RunRecord;
    /** Insertion order: runs are recorded as they finish, so a higher sequence is newer. */
    readonly seq: number;
}

/** Keeps the most recent runs of each task in memory. Lost when the process exits. */
export class MemoryStore implements Store {
    readonly #historyLimit: number;
    readonly #entriesByTask = new Map<string, Entry[]>();
    #seq = 0;

    constructor(options: MemoryStoreOptions = {}) {
        const limit = options.historyLimit ?? 100;
        if (!Number.isInteger(limit) || limit < 0) {
            throw new RangeError(`historyLimit must be a whole number of at least 0, got ${limit}`);
        }
        this.#historyLimit = limit;
    }

    recordRun(run: RunRecord): void {
        if (this.#historyLimit === 0) {
            return;
        }
        let entries = this.#entriesByTask.get(run.task);
        if (entries === undefined) {
            entries = [];
            this.#entriesByTask.set(run.task, entries);
        }
        entries.push({ run, seq: this.#seq++ });
        if (entries.length > this.#historyLimit) {
            entries.splice(0, entries.length - this.#historyLimit);
        }
    }

    listRuns(query: RunQuery = {}): RunRecord[] {
        const entries =
            query.task === undefined
                ? [...this.#entriesByTask.values()].flat()
                : (this.#entriesByTask.get(query.task) ?? []);
        return entries
            .filter(entry => query.outcome === undefined || entry.run.outcome === query.outcome)
            .sort((a, b) => b.seq - a.seq)
            .slice(0, query.limit ?? DEFAULT_QUERY_LIMIT)
            .map(entry => entry.run);
    }
}
