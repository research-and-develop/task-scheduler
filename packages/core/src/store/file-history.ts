import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { StoreQuery } from '../run/query.ts';
import type { RunRecord } from '../run/types.ts';
import { append, fileSize, readBytes, truncate, writeAtomic } from './file-io.ts';
import { RunIndex } from './run-index.ts';
import type { StorePage } from './store.ts';

/** `runs.jsonl` is compacted once it holds more than twice what the index keeps plus this many lines. */
const LINE_SLACK = 1000;
const NEWLINE = 0x0a;

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** One line of `runs.jsonl`, or undefined for a line that isn't one (it's skipped, and dropped at compaction). */
function parseLine(line: string): { seq: number; run: RunRecord } | undefined {
    let value: unknown;
    try {
        value = JSON.parse(line);
    } catch {
        return undefined;
    }
    if (!isObject(value) || !Number.isSafeInteger(value.seq) || (value.seq as number) < 0) return undefined;
    const { run } = value;
    if (!isObject(run) || typeof run.task !== 'string' || typeof run.startedAt !== 'string') return undefined;
    return { seq: value.seq as number, run: run as unknown as RunRecord };
}

const toLine = (seq: number, run: RunRecord) => `${JSON.stringify({ seq, run })}\n`;

/**
 * Run history in `runs.jsonl`: one `{ seq, run }` per line, appended in the order recorded. Queries use an
 * index of the last `historyLimit` runs per task, rebuilt from the file whenever it changed size (another
 * process, or a restart, wrote to it). Cursors are `f:<seq>`.
 */
export class FileHistory {
    readonly #path: string;
    readonly #temp: string;
    readonly #limit: number;
    #index: RunIndex;
    #nextSeq = 0;
    #lines = 0;
    /** The file's size when last read or written by this instance; undefined until then. */
    #size: number | undefined;
    /** Whether this instance made sure the file ends in a whole line, so an append can't glue onto a torn one. */
    #repaired = false;
    #compactFailure: string | undefined;

    readonly #flush: boolean;

    constructor(path: string, temp: string, limit: number, flush: boolean) {
        this.#flush = flush;
        this.#path = path;
        this.#temp = temp;
        this.#limit = limit;
        this.#index = new RunIndex(limit, 'f');
    }

    /** The sequence number the next run gets. */
    get nextSeq(): number {
        return this.#nextSeq;
    }

    /**
     * Reads the file again. With `repair` (only the lease holder writes), cuts a torn last line (a crash
     * mid-append) at the last newline, and compacts the file if it's over. Sequence numbers continue from
     * at least `minSeq`, so a cut or compacted file can't reuse numbers a cursor still holds.
     */
    load(minSeq: number, repair: boolean): void {
        const bytes = readBytes(this.#path) ?? Buffer.alloc(0);
        let end = bytes.length;
        if (end > 0 && bytes[end - 1] !== NEWLINE) {
            end = bytes.lastIndexOf(NEWLINE) + 1;
            if (repair) truncate(this.#path, end);
        }
        const index = new RunIndex(this.#limit, 'f');
        let lines = 0;
        let last = -1;
        for (const line of bytes.subarray(0, end).toString('utf8').split('\n')) {
            if (line === '') continue;
            lines++;
            const entry = parseLine(line);
            if (entry === undefined) continue;
            index.add(entry.run, entry.seq);
            last = Math.max(last, entry.seq);
        }
        this.#index = index;
        this.#lines = lines;
        this.#nextSeq = Math.max(this.#nextSeq, minSeq, last + 1);
        this.#size = repair ? end : bytes.length;
        if (!repair) return;
        this.#repaired = true;
        if (this.#isOver()) {
            try {
                this.#compact();
            } catch {
                // the next append tries again, and reports it
            }
        }
    }

    /** Appends a run. `minSeq` reads the stored `nextSeq`, for a first write without a claim. */
    record(run: RunRecord, minSeq: () => number): void {
        if (!this.#repaired) this.load(minSeq(), true);
        const seq = this.#nextSeq++;
        if (this.#limit === 0) return;
        const line = toLine(seq, run);
        append(this.#path, line);
        this.#lines++;
        this.#size = (this.#size ?? 0) + Buffer.byteLength(line);
        this.#index.add(run, seq);
        if (this.#isOver()) this.#compactOrReport();
    }

    /** Matching runs, newest first. */
    list(query: StoreQuery): StorePage {
        if (this.#size === undefined || fileSize(this.#path) !== this.#size) this.load(0, false);
        return this.#index.list(query);
    }

    #isOver(): boolean {
        return this.#lines > 2 * this.#index.size + LINE_SLACK;
    }

    /** A failed compaction is reported once (the run itself was recorded) and tried again at the next append. */
    #compactOrReport(): void {
        try {
            this.#compact();
            this.#compactFailure = undefined;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (message === this.#compactFailure) return;
            this.#compactFailure = message;
            throw new TaskSchedulerError(
                ErrorCode.INTERNAL,
                `recorded the run, but couldn't compact ${this.#path}; trying again at the next run: ${message}`,
                { cause: error }
            );
        }
    }

    /** Rewrites the file with only the runs the index keeps, through a temp file and a rename. */
    #compact(): void {
        const kept = this.#index.all();
        const text = kept.map(entry => toLine(entry.seq, entry.run)).join('');
        writeAtomic(this.#path, this.#temp, text, { flush: this.#flush });
        this.#lines = kept.length;
        this.#size = Buffer.byteLength(text);
    }
}
