import { encodeState } from './encode-state.ts';
import { invalidFile, readJson } from './file-io.ts';
import { writeAtomic } from './file-write.ts';

/** Marks `state.json` as this store's, so a stray JSON file in the directory isn't mistaken for it. */
export const STATE_FORMAT = 'task-scheduler/file-store';
/** Version 1 only ever gains optional fields; a reader that doesn't know them writes them back (`unknown`). */
export const STATE_VERSION = 1;

/** `state.json`: every task's stored state, and who saved it when. */
export interface StateDoc {
    /** The save's `request.now`, epoch ms. */
    readonly savedAt: number;
    readonly owner: string;
    /** The epoch of the lease it was saved under. */
    readonly epoch: number;
    /** The next history sequence number when it was saved, so a cut `runs.jsonl` can't reuse numbers. */
    readonly nextSeq: number;
    /** By task name, in a Map so a name like `__proto__` is just a name. */
    readonly tasks: ReadonlyMap<string, unknown>;
    /** Top-level fields this version doesn't know. */
    readonly unknown?: Readonly<Record<string, unknown>>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/**
 * The state in `path`, or undefined if there is none yet. A file that isn't this store's state, or that a
 * newer version wrote, is STORE_INVALID: starting without it would silently resume paused tasks.
 */
export function readState(path: string): StateDoc | undefined {
    const value = readJson(path);
    if (value === undefined) return undefined;
    if (!isObject(value) || value.format !== STATE_FORMAT) {
        throw invalidFile(path, `isn't a task-scheduler state file (it needs "format": "${STATE_FORMAT}")`);
    }
    if (!isCount(value.version) || value.version === 0) throw invalidFile(path, 'has no valid "version"');
    if (value.version > STATE_VERSION) {
        throw invalidFile(
            path,
            `was written by a newer version of the scheduler (format version ${value.version}; this one reads ${STATE_VERSION})`,
            'upgrade @research-and-develop/task-scheduler to use it, or move it aside to start fresh (with the scheduler stopped)'
        );
    }
    const { format: _format, version: _version, savedAt, owner, epoch, nextSeq, tasks, ...unknown } = value;
    if (!Number.isFinite(savedAt) || typeof owner !== 'string' || !isCount(epoch) || !isCount(nextSeq) || !isObject(tasks)) {
        throw invalidFile(path, 'is missing savedAt, owner, epoch, nextSeq or tasks, or one of them has the wrong type');
    }
    return { savedAt: savedAt as number, owner, epoch, nextSeq, tasks: new Map(Object.entries(tasks)), unknown };
}

/**
 * Writes the state through a temp file and a rename, indented so a person can read it, and reset a task by
 * deleting its key under `tasks` while the scheduler is stopped (the one edit that is promised to work). Throws
 * INVALID_ARGUMENT, before touching the file, if a task's state can't be turned into JSON.
 */
export function writeState(path: string, temp: string, doc: StateDoc, flush: boolean): void {
    let text: string;
    try {
        text = JSON.stringify(toJson(doc), null, 2);
    } catch (error) {
        // Find the task it was, for the message.
        for (const [name, state] of doc.tasks) encodeState(name, state);
        throw error;
    }
    writeAtomic(path, temp, `${text}\n`, { flush });
}

const toJson = (doc: StateDoc) => ({
    format: STATE_FORMAT,
    version: STATE_VERSION,
    savedAt: doc.savedAt,
    owner: doc.owner,
    epoch: doc.epoch,
    nextSeq: doc.nextSeq,
    ...doc.unknown,
    tasks: Object.fromEntries(doc.tasks)
});
