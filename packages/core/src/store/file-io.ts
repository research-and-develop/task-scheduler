/**
 * The file operations `FileStore` builds on, reading half (`file-write.ts` has the other): synchronous, so writes
 * happen in call order without a queue and a crash can only land between two of them. Every failure becomes a
 * `TaskSchedulerError` naming the path.
 */
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import { codeOf, isBusy, retrying } from './fs-retry.ts';

const DIR_MODE = 0o700;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A file-system call failed (permissions, disk full, a busy file): INTERNAL, with the path and the cause. */
export function fsFailure(error: unknown, action: string, path: string): TaskSchedulerError {
    if (error instanceof TaskSchedulerError) return error;
    const hint = isBusy(error) ? '; if another program has it open (an editor, antivirus, a backup), close it' : '';
    return new TaskSchedulerError(ErrorCode.INTERNAL, `couldn't ${action} ${path}: ${messageOf(error)}${hint}`, { cause: error });
}

/** A file the store can't use: STORE_INVALID, with the path and the way out. */
export function invalidFile(
    path: string,
    problem: string,
    fix = 'restore it from a backup, or move it aside to start fresh (with the scheduler stopped)'
): TaskSchedulerError {
    return new TaskSchedulerError(ErrorCode.STORE_INVALID, `${path} ${problem}; ${fix}`);
}

/** Runs `body`, turning what it throws into an `fsFailure`. */
export function attempt<T>(action: string, path: string, body: () => T): T {
    try {
        return body();
    } catch (error) {
        throw fsFailure(error, action, path);
    }
}

/** `body`'s result, or undefined if it failed because the file doesn't exist. */
export function ifPresent<T>(body: () => T): T | undefined {
    try {
        return body();
    } catch (error) {
        if (codeOf(error) === 'ENOENT') return undefined;
        throw error;
    }
}

/** Creates the directory if it's missing and returns its real path, so `./a` and `a` are the same store. */
export function openDir(dir: string): string {
    return attempt('create the directory', dir, () => {
        mkdirSync(dir, { recursive: true, mode: DIR_MODE });
        return realpathSync(dir);
    });
}

/** A file's bytes and its modification time, read through one handle so they belong together. */
export interface FileContents {
    readonly bytes: Buffer;
    /** Epoch ms, rounded to whole milliseconds. */
    readonly modifiedMs: number;
}

/** The file, or undefined if it doesn't exist. Refuses a symlink, so the store can't be pointed elsewhere. */
export function readFile(path: string): FileContents | undefined {
    return attempt('read', path, () => {
        const open = () => {
            if (lstatSync(path).isSymbolicLink()) {
                throw invalidFile(path, 'is a symbolic link, which the store refuses to follow', 'delete the link (with the scheduler stopped)');
            }
            return openSync(path, 'r');
        };
        const fd = ifPresent(() => retrying(open));
        if (fd === undefined) return undefined;
        try {
            return { modifiedMs: Math.round(fstatSync(fd).mtimeMs), bytes: readFileSync(fd) };
        } finally {
            closeSync(fd);
        }
    });
}

/** The file's bytes, or undefined if it doesn't exist. */
export function readBytes(path: string): Buffer | undefined {
    return readFile(path)?.bytes;
}

/** What a file is right now, without reading it (of the path itself, not a symlink's target). */
export interface FileInfo {
    /** Which file it is: a rename over the path changes it. 0 on file systems without inode numbers (FAT, exFAT). */
    readonly inode: bigint;
    readonly size: number;
    /** Epoch ms, rounded to whole milliseconds. */
    readonly modifiedMs: number;
    /** Inode, size and exact modification time as one text: a rename over the file, a write or a touch changes it. */
    readonly mark: string;
}

/** The file's identity, size and time; undefined if it doesn't exist. */
export function fileInfo(path: string): FileInfo | undefined {
    return attempt('read', path, () => {
        const stat = ifPresent(() => retrying(() => lstatSync(path, { bigint: true })));
        if (stat === undefined) return undefined;
        const { ino, size, mtimeNs } = stat;
        return { inode: ino, size: Number(size), modifiedMs: Math.round(Number(mtimeNs) / 1e6), mark: `${ino}:${size}:${mtimeNs}` };
    });
}

/** The file parsed as JSON, or undefined if it doesn't exist. Text that isn't JSON is STORE_INVALID. */
export function readJson(path: string): unknown {
    const bytes = readBytes(path);
    return bytes === undefined ? undefined : parseJson(path, bytes);
}

/** `bytes` (read from `path`) parsed as JSON. Text that isn't JSON is STORE_INVALID, with `fix` as the way out. */
export function parseJson(path: string, bytes: Buffer, fix?: string): unknown {
    try {
        return JSON.parse(bytes.toString('utf8')) as unknown;
    } catch (error) {
        throw invalidFile(path, `isn't valid JSON (${messageOf(error)})`, fix);
    }
}

/** The temp file a write to `<dir>/<base>.json` (or `.jsonl`) goes through. */
export const tempPath = (dir: string, base: string, tag: string) => join(dir, `${base}.${tag}.tmp`);
