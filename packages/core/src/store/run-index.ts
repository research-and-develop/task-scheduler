import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { StoreQuery } from '../run/query.ts';
import type { RunRecord } from '../run/types.ts';
import type { StorePage } from './store.ts';

/** One run in the index. */
export interface IndexedRun {
    readonly run: RunRecord;
    /** The store's sequence number: runs are recorded as they finish, so a higher sequence is newer. */
    readonly seq: number;
    /** `startedAt` as epoch ms, for `since` and `before`. */
    readonly startedMs: number;
}

/** Checks `historyLimit` (default 100): a whole number of at least 0. */
export function parseHistoryLimit(limit: number = 100): number {
    if (!Number.isInteger(limit) || limit < 0) {
        throw new RangeError(`historyLimit must be a whole number of at least 0, got ${limit}`);
    }
    return limit;
}

/**
 * The most recent `limit` runs of each task, and the query rules the bundled stores share. Cursors are
 * `<prefix>:<seq>`, meaning "the runs recorded before sequence number seq"; one pointing at runs the limit
 * has evicted still works.
 */
export class RunIndex {
    readonly #limit: number;
    readonly #prefix: string;
    readonly #cursor: RegExp;
    readonly #byTask = new Map<string, IndexedRun[]>();
    #size = 0;

    constructor(limit: number, prefix: string) {
        this.#limit = limit;
        this.#prefix = prefix;
        this.#cursor = new RegExp(`^${prefix}:(\\d{1,15})$`);
    }

    /** How many runs the index holds, over all tasks. */
    get size(): number {
        return this.#size;
    }

    /** Adds a run. Sequence numbers must grow. */
    add(run: RunRecord, seq: number): void {
        if (this.#limit === 0) return;
        let entries = this.#byTask.get(run.task);
        if (entries === undefined) {
            entries = [];
            this.#byTask.set(run.task, entries);
        }
        entries.push({ run, seq, startedMs: Date.parse(run.startedAt) });
        this.#size++;
        if (entries.length > this.#limit) {
            this.#size -= entries.length - this.#limit;
            entries.splice(0, entries.length - this.#limit);
        }
    }

    /** Every run held, oldest first. */
    all(): IndexedRun[] {
        return [...this.#byTask.values()].flat().sort((a, b) => a.seq - b.seq);
    }

    /** Matching runs, newest first by sequence number, at most `query.limit`. */
    list(query: StoreQuery): StorePage {
        const olderThan = query.cursor === undefined ? Infinity : this.#readCursor(query.cursor);
        const entries =
            query.tasks === undefined
                ? [...this.#byTask.values()].flat()
                : query.tasks.flatMap(task => this.#byTask.get(task) ?? []);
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
            ...(matching.length > query.limit && last !== undefined ? { next: `${this.#prefix}:${last.seq}` } : {})
        };
    }

    #readCursor(cursor: string): number {
        const match = this.#cursor.exec(cursor);
        if (match === null) {
            throw new TaskSchedulerError(
                ErrorCode.INVALID_ARGUMENT,
                `history(): ${JSON.stringify(cursor)} isn't a cursor from this store; pass the "next" of a previous page`
            );
        }
        return Number(match[1]);
    }
}
