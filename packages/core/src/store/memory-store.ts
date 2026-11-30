import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { StoreQuery } from '../run/query.ts';
import type { RunRecord } from '../run/types.ts';
import type { Store, StorePage } from './store.ts';

export interface MemoryStoreOptions {
    /** How many finished runs to keep per task. Default 100. */
    historyLimit?: number;
}

interface Entry {
    readonly run: RunRecord;
    /** Insertion order: runs are recorded as they finish, so a higher sequence is newer. */
    readonly seq: number;
    /** `startedAt` as epoch ms, for `since` and `before`. */
    readonly startedMs: number;
}

/** `m:<seq>`: the runs recorded before sequence number seq. */
const CURSOR = /^m:(\d{1,15})$/;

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
        entries.push({ run, seq: this.#seq++, startedMs: Date.parse(run.startedAt) });
        if (entries.length > this.#historyLimit) {
            entries.splice(0, entries.length - this.#historyLimit);
        }
    }

    /**
     * Pages newest first by sequence number. A cursor pointing at runs that `historyLimit` has evicted
     * still works: it means "older than that".
     */
    listRuns(query: StoreQuery): StorePage {
        const olderThan = query.cursor === undefined ? Infinity : readCursor(query.cursor);
        const entries =
            query.tasks === undefined
                ? [...this.#entriesByTask.values()].flat()
                : query.tasks.flatMap(task => this.#entriesByTask.get(task) ?? []);
        const matching = entries
            .filter(
                ({ run, seq, startedMs }) =>
                    seq < olderThan &&
                    (query.outcome === undefined || run.outcome === query.outcome) &&
                    (query.trigger === undefined || run.trigger === query.trigger) &&
                    (query.since === undefined || startedMs >= query.since) &&
                    (query.before === undefined || startedMs < query.before)
            )
            .sort((a, b) => b.seq - a.seq);
        const page = matching.slice(0, query.limit);
        const last = page.at(-1);
        return {
            runs: page.map(entry => entry.run),
            ...(matching.length > query.limit && last !== undefined ? { next: `m:${last.seq}` } : {})
        };
    }
}

function readCursor(cursor: string): number {
    const match = CURSOR.exec(cursor);
    if (match === null) {
        throw new TaskSchedulerError(
            ErrorCode.INVALID_ARGUMENT,
            `history(): ${JSON.stringify(cursor)} isn't a cursor from this store; pass the "next" of a previous page`
        );
    }
    return Number(match[1]);
}
