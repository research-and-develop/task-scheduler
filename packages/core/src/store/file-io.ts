/**
 * The file operations `FileStore` builds on: synchronous, so writes happen in call order without a queue
 * and a crash can only land between two of them. Every failure becomes a `TaskSchedulerError` naming the path.
 */
import {
    appendFileSync,
    closeSync,
    fsyncSync,
    lstatSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    statSync,
    truncateSync,
    unlinkSync,
    writeSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { ErrorCode, TaskSchedulerError } from '../errors.ts';

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
/** Temp files this store writes: `<base>.<tag>.tmp`. */
const TEMP_FILE = /^(?:state|lease|runs)\..+\.tmp$/;

const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A file-system call failed (permissions, disk full, a busy file): INTERNAL, with the path and the cause. */
export function fsFailure(error: unknown, action: string, path: string): TaskSchedulerError {
    if (error instanceof TaskSchedulerError) return error;
    return new TaskSchedulerError(ErrorCode.INTERNAL, `couldn't ${action} ${path}: ${messageOf(error)}`, { cause: error });
}

/** A file the store can't use: STORE_INVALID, with the path and the way out. */
export function invalidFile(
    path: string,
    problem: string,
    fix = 'restore it from a backup, or move it aside to start fresh (with the scheduler stopped)'
): TaskSchedulerError {
    return new TaskSchedulerError(ErrorCode.STORE_INVALID, `${path} ${problem}; ${fix}`);
}

function attempt<T>(action: string, path: string, body: () => T): T {
    try {
        return body();
    } catch (error) {
        throw fsFailure(error, action, path);
    }
}

/** Creates the directory if it's missing and returns its real path, so `./a` and `a` are the same store. */
export function openDir(dir: string): string {
    return attempt('create the directory', dir, () => {
        mkdirSync(dir, { recursive: true, mode: DIR_MODE });
        return realpathSync(dir);
    });
}

/** The file's bytes, or undefined if it doesn't exist. Refuses a symlink, so the store can't be pointed elsewhere. */
export function readBytes(path: string): Buffer | undefined {
    return attempt('read', path, () => {
        let isLink: boolean;
        try {
            isLink = lstatSync(path).isSymbolicLink();
        } catch (error) {
            if (codeOf(error) === 'ENOENT') return undefined;
            throw error;
        }
        if (isLink) throw invalidFile(path, 'is a symbolic link, which the store refuses to follow');
        return readFileSync(path);
    });
}

/** The file's size in bytes; 0 if it doesn't exist. */
export function fileSize(path: string): number {
    return attempt('read', path, () => {
        try {
            return statSync(path).size;
        } catch (error) {
            if (codeOf(error) === 'ENOENT') return 0;
            throw error;
        }
    });
}

/** The file parsed as JSON, or undefined if it doesn't exist. Text that isn't JSON is STORE_INVALID. */
export function readJson(path: string): unknown {
    const bytes = readBytes(path);
    if (bytes === undefined) return undefined;
    try {
        return JSON.parse(bytes.toString('utf8')) as unknown;
    } catch (error) {
        throw invalidFile(path, `isn't valid JSON (${messageOf(error)})`);
    }
}

/** The temp file a write to `<dir>/<base>.json` (or `.jsonl`) goes through. */
export const tempPath = (dir: string, base: string, tag: string) => join(dir, `${base}.${tag}.tmp`);

/**
 * Replaces `path` with `text` in one step: write a temp file, flush it to disk, rename it over `path`, then
 * flush the directory. After a crash the file is either the old one or the new one, never half of each.
 */
export function writeAtomic(path: string, temp: string, text: string): void {
    attempt('write', path, () => {
        const fd = openSync(temp, 'w', FILE_MODE);
        try {
            writeSync(fd, text);
            fsyncSync(fd);
        } finally {
            closeSync(fd);
        }
        try {
            renameSync(temp, path);
        } catch (error) {
            removeQuietly(temp);
            throw error;
        }
        syncDir(dirname(path));
    });
}

/** Appends without flushing: the last few records may be lost in a power cut, which history can afford. */
export function append(path: string, text: string): void {
    attempt('append to', path, () => appendFileSync(path, text, { mode: FILE_MODE }));
}

/** Cuts the file to `length` bytes. */
export function truncate(path: string, length: number): void {
    attempt('truncate', path, () => truncateSync(path, length));
}

/** Deletes the file if it exists. */
export function remove(path: string): void {
    attempt('delete', path, () => {
        try {
            unlinkSync(path);
        } catch (error) {
            if (codeOf(error) !== 'ENOENT') throw error;
        }
    });
}

/** Deletes temp files a crash left behind. */
export function removeStaleTemps(dir: string): void {
    const names = attempt('list', dir, () => readdirSync(dir));
    for (const name of names) {
        if (TEMP_FILE.test(name)) remove(join(dir, name));
    }
}

function removeQuietly(path: string): void {
    try {
        unlinkSync(path);
    } catch {
        // the rename's error is the one worth reporting
    }
}

/** Flushes a rename to disk. Windows can't open a directory for that (EPERM), and doesn't need it. */
function syncDir(dir: string): void {
    if (process.platform === 'win32') return;
    const fd = openSync(dir, 'r');
    try {
        fsyncSync(fd);
    } finally {
        closeSync(fd);
    }
}
