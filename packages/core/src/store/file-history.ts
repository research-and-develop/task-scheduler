import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { StoreQuery } from '../run/query.ts';
import type { RunRecord } from '../run/types.ts';
import { fileInfo, readBytes } from './file-io.ts';
import { append, truncate, writeAtomic } from './file-write.ts';
import { RunIndex } from './run-index.ts';
import type { StorePage } from './store.ts';
import { isStoredRun } from './stored-run.ts';

/**
 * The version of a line, `{ v, seq, run }`; a line without `v` is version 1. `v` and `seq` keep their meaning in
 * every version. The run may gain optional fields without a new one; anything else in the line needs it, since
 * compaction writes back only these three.
 */
const LINE_VERSION = 1;
/** `runs.jsonl` is compacted once it holds more than twice what the index keeps plus this many lines. */
const LINE_SLACK = 1000;
const NEWLINE = 0x0a;

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * One line of `runs.jsonl`, or undefined for a line that isn't one (it's skipped, and dropped at compaction).
 * Without `run` it was written by a newer version: not listed, but kept as it is.
 */
function parseLine(line: string): { seq: number; run?: RunRecord } | undefined {
    let value: unknown;
    try {
        value = JSON.parse(line);
    } catch {
        return undefined;
    }
    if (!isObject(value) || !Number.isSafeInteger(value.seq) || (value.seq as number) < 0) return undefined;
    const { v = LINE_VERSION, run } = value;
    const seq = value.seq as number;
    if (Number.isSafeInteger(v) && (v as number) > LINE_VERSION) return { seq };
    return v === LINE_VERSION && isStoredRun(run) ? { seq, run } : undefined;
}

const toLine = (seq: number, run: RunRecord) => `${JSON.stringify({ v: LINE_VERSION, seq, run })}\n`;

/**
 * Run history in `runs.jsonl`: one `{ v, seq, run }` per line, appended in the order recorded. Queries use an
 * index of the last `historyLimit` runs per task, rebuilt from the file whenever somebody else changed it (judged by
 * its inode, size and modification time). Cursors are `f:<seq>`.
 */
export class FileHistory {
    readonly #path: string;
    readonly #temp: string;
    readonly #limit: number;
    #index: RunIndex;
    /** Lines a newer version wrote, as they are, oldest first. Only that version adds any, so they can't pile up. */
    #newer: { readonly seq: number; readonly line: string }[] = [];
    #nextSeq = 0;
    /** The file's other lines: this version's and junk. */
    #lines = 0;
    /** The file as this instance last read or wrote it: its mark (undefined: no file) and its size. */
    #mark: string | undefined;
    #size = 0;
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
        // Taken before the read: if the file changes in between, the next mark won't match.
        this.#mark = fileInfo(this.#path)?.mark;
        const bytes = readBytes(this.#path) ?? Buffer.alloc(0);
        let end = bytes.length;
        if (end > 0 && bytes[end - 1] !== NEWLINE) {
            end = bytes.lastIndexOf(NEWLINE) + 1;
            if (repair) truncate(this.#path, end);
        }
        const index = new RunIndex(this.#limit, 'f');
        const newer: { seq: number; line: string }[] = [];
        let lines = 0;
        let last = -1;
        for (const line of bytes.subarray(0, end).toString('utf8').split('\n')) {
            if (line === '') continue;
            const entry = parseLine(line);
            if (entry !== undefined) last = Math.max(last, entry.seq);
            if (entry !== undefined && entry.run === undefined) {
                newer.push({ seq: entry.seq, line: `${line}\n` });
                continue;
            }
            lines++;
            if (entry?.run !== undefined) index.add(entry.run, entry.seq);
        }
        this.#index = index;
        this.#newer = newer;
        this.#lines = lines;
        this.#nextSeq = Math.max(this.#nextSeq, minSeq, last + 1);
        this.#size = bytes.length;
        if (!repair) return;
        if (end !== bytes.length) this.#wrote(end);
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
        this.#wrote(this.#size + Buffer.byteLength(line));
        this.#index.add(run, seq);
        if (this.#isOver()) this.#compactOrReport();
    }

    /** Matching runs, newest first. */
    list(query: StoreQuery): StorePage {
        this.#refresh();
        return this.#index.list(query);
    }

    /** Reads the file again if it isn't as this instance last saw it. */
    #refresh(): void {
        if (fileInfo(this.#path)?.mark !== this.#mark) this.load(0, false);
    }

    /** This instance changed the file, which should now have `size` bytes. If not, somebody else wrote too. */
    #wrote(size: number): void {
        const info = fileInfo(this.#path);
        this.#size = size;
        this.#mark = info?.size === size ? info.mark : 'changed';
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

    /**
     * Rewrites the file with only the runs the index keeps, through a temp file and a rename. Lines a newer
     * version wrote stay, so trying an older version for a while loses no history. So do runs somebody else added.
     */
    #compact(): void {
        this.#refresh();
        const kept = this.#index.all();
        const lines = [...this.#newer, ...kept.map(({ seq, run }) => ({ seq, line: toLine(seq, run) }))];
        const text = lines.sort((a, b) => a.seq - b.seq).map(({ line }) => line).join('');
        writeAtomic(this.#path, this.#temp, text, { flush: this.#flush });
        this.#lines = kept.length;
        this.#wrote(Buffer.byteLength(text));
    }
}
