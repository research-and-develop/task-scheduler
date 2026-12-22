/** The file operations `FileStore` builds on, writing half: atomic replacement, appends, removal, cleanup. */
import {
    appendFileSync,
    closeSync,
    fsyncSync,
    futimesSync,
    openSync,
    readdirSync,
    renameSync,
    truncateSync,
    unlinkSync,
    utimesSync,
    writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { attempt, ifPresent } from './file-io.ts';
import { codeOf, retrying } from './fs-retry.ts';

const FILE_MODE = 0o600;
/** What a crash can leave behind: temp files (`<base>.<tag>.tmp`) and claim locks moved aside. */
const LEFTOVER = /^(?:(?:state|lease|runs|claim)\..+\.tmp|claim\.lock\..+\.stale)$/;

export interface WriteOptions {
    /** Flush to disk before the rename and after it (default true). Without it, a power cut can lose the write. */
    readonly flush: boolean;
    /** Sets the file's modification time before the rename, so the new file arrives with it. */
    readonly modifiedMs?: number;
    /** Called right before the rename, once the new file is safely on disk. Throwing gives up the write. */
    readonly check?: () => void;
}

/** Creates `path` with `text` and a modification time. Fails with EEXIST if it exists; leaves nothing after a failure. */
export function createFile(path: string, text: string, modifiedMs: number): void {
    writeNew(path, 'wx', text, { flush: false, modifiedMs });
}

/** Writes a whole new file, however many writes that takes. A failure after it was opened deletes it. */
function writeNew(path: string, flags: 'w' | 'wx', text: string, { flush, modifiedMs }: WriteOptions): void {
    const fd = openSync(path, flags, FILE_MODE);
    let done = false;
    try {
        writeFileSync(fd, text);
        if (modifiedMs !== undefined) futimesSync(fd, modifiedMs / 1000, modifiedMs / 1000);
        if (flush) fsyncSync(fd);
        done = true;
    } finally {
        closeSync(fd);
        if (!done) removeQuietly(path);
    }
}

/**
 * Replaces `path` with `text` in one step: write a temp file, flush it to disk, rename it over `path`, then
 * flush the directory. After a crash the file is either the old one or the new one, never half of each.
 */
export function writeAtomic(path: string, temp: string, text: string, options: WriteOptions): void {
    attempt('write', path, () => {
        writeNew(temp, 'w', text, options);
        try {
            retrying(() => {
                options.check?.();
                renameSync(temp, path);
            });
        } catch (error) {
            removeQuietly(temp);
            throw error;
        }
        if (options.flush) syncDir(dirname(path));
    });
}

/**
 * Sets the file's modification time, without writing it: nothing to flush and nothing to tear. Losing it in a
 * power cut only makes the time older. Does nothing if the file doesn't exist.
 */
export function touch(path: string, modifiedMs: number): void {
    attempt('update', path, () => ifPresent(() => retrying(() => utimesSync(path, modifiedMs / 1000, modifiedMs / 1000))));
}

/** Appends without flushing: the last few records may be lost in a power cut, which history can afford. */
export function append(path: string, text: string): void {
    attempt('append to', path, () => {
        // Only opening it is tried again: a write that failed halfway must not be repeated.
        const fd = retrying(() => openSync(path, 'a', FILE_MODE));
        try {
            appendFileSync(fd, text);
        } finally {
            closeSync(fd);
        }
    });
}

/** Cuts the file to `length` bytes. */
export function truncate(path: string, length: number): void {
    attempt('truncate', path, () => retrying(() => truncateSync(path, length)));
}

/** Moves the file. False if it doesn't exist. */
export function move(from: string, to: string): boolean {
    return attempt('move', from, () => {
        const moved = ifPresent(() => {
            retrying(() => renameSync(from, to));
            return true;
        });
        return moved ?? false;
    });
}

/** Deletes the file if it exists. */
export function remove(path: string): void {
    attempt('delete', path, () => ifPresent(() => retrying(() => unlinkSync(path))));
}

/** Deletes the file if that works: for cleaning up, where a failure changes nothing. */
export function removeQuietly(path: string): void {
    try {
        remove(path);
    } catch {
        // it stays until the next claim cleans up
    }
}

/** Deletes what a crash left behind, as far as that works. Only for the holder of the claim lock. */
export function removeLeftovers(dir: string): void {
    let names: string[];
    try {
        names = readdirSync(dir);
    } catch {
        return;
    }
    for (const name of names) {
        if (LEFTOVER.test(name)) removeQuietly(join(dir, name));
    }
}

/** Flushes a rename to disk. Windows can't open a directory for that (EPERM), and doesn't need it. */
function syncDir(dir: string): void {
    if (process.platform === 'win32') return;
    const fd = openSync(dir, 'r');
    try {
        fsyncSync(fd);
    } catch (error) {
        // Some file systems can't flush a directory. The file itself was flushed.
        if (codeOf(error) !== 'EINVAL' && codeOf(error) !== 'ENOTSUP') throw error;
    } finally {
        closeSync(fd);
    }
}
