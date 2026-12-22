import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import { fileInfo, fsFailure, readBytes, tempPath, type FileInfo } from './file-io.ts';
import { createFile, move, remove, removeQuietly } from './file-write.ts';
import { codeOf } from './fs-retry.ts';
import { sleepSync } from '../time/sleep-sync.ts';

/** A claim takes milliseconds. A lock this old was left by a process that crashed or froze: it can be broken. */
const LOCK_STALE_MS = 10_000;
/** Tries to get the lock before giving up, and the pause between them. */
const LOCK_TRIES = 3;
const LOCK_RETRY_MS = 20;

/** Windows says these for a lock that is just being deleted, and every system for a directory it can't write. */
const DENIED = new Set<unknown>(['EPERM', 'EACCES', 'EBUSY']);

export interface ClaimLockOptions {
    /** The store's directory. */
    readonly dir: string;
    /** Unique per store instance, for the names of files moved aside. */
    readonly tag: string;
    readonly owner: string;
    /** The scheduler's clock: the lock's modification time, and what other locks' ages are measured on. */
    readonly now: number;
    readonly tries?: number;
    /** For tests: how the lock file is created. */
    readonly create?: typeof createFile;
}

/** The claim lock, held. */
export interface ClaimLock {
    /** Throws STORE_LOCKED unless this lock is still in place: another process may have judged it stale and broken it. */
    readonly check: () => void;
    /** Deletes the lock, if it's still this one. Never throws: one left behind is broken once it's stale. */
    readonly release: () => void;
}

/** STORE_LOCKED: another process is in the middle of a claim. `start()` tries again. */
export function claimingError(dir: string): TaskSchedulerError {
    return new TaskSchedulerError(ErrorCode.STORE_LOCKED, `${dir}: another scheduler is claiming this store`);
}

/**
 * Takes `claim.lock`, so that only one process at a time claims or releases the store. Its age decides only when to
 * break it, never who holds the store: whoever claims checks, around its write, that the lock is still its own.
 * Throws STORE_LOCKED if another process keeps it, and INTERNAL if the directory can't be written.
 */
export function takeClaimLock(options: ClaimLockOptions): ClaimLock {
    const { dir, tag, owner, now, tries = LOCK_TRIES, create = createFile } = options;
    const path = join(dir, 'claim.lock');
    const text = `${JSON.stringify({ owner, token: randomUUID() })}\n`;
    let broken = false;
    let denied: unknown;
    let left = tries;
    while (left > 0) {
        const failure = failureOf(() => create(path, text, now));
        if (failure === undefined) return heldLock(dir, path, text);
        const isDenied = DENIED.has(codeOf(failure));
        if (!isDenied && codeOf(failure) !== 'EEXIST') throw fsFailure(failure, 'write', path);
        const found = fileInfo(path);
        denied = isDenied && found === undefined ? failure : undefined;
        if (!broken && found !== undefined && Math.abs(now - found.modifiedMs) >= LOCK_STALE_MS) {
            broken = true;
            breakLock(dir, path, tag, found);
            continue;
        }
        left--;
        if (left > 0) sleepSync(LOCK_RETRY_MS);
    }
    // Refused without a lock in the way: a lock still being deleted, or a directory this process can't write.
    if (denied !== undefined && !canWrite(dir, tag, now)) throw fsFailure(denied, 'write', path);
    throw claimingError(dir);
}

function heldLock(dir: string, path: string, text: string): ClaimLock {
    const isOurs = () => {
        try {
            return readBytes(path)?.toString('utf8') === text;
        } catch {
            return false; // a lock that can't be read can't be relied on
        }
    };
    return {
        check() {
            if (!isOurs()) throw claimingError(dir);
        },
        release() {
            if (isOurs()) removeQuietly(path);
        }
    };
}

/**
 * Moves a stale lock out of the way. Two processes may judge the same lock stale, and the slower one then moves the
 * faster one's new lock: it sees that by the mark and gives up, and the faster one fails its next check.
 */
function breakLock(dir: string, path: string, tag: string, stale: FileInfo): void {
    const aside = `${path}.${tag}.stale`;
    if (!move(path, aside)) return;
    const moved = fileInfo(aside);
    removeQuietly(aside);
    if (moved?.mark !== stale.mark) throw claimingError(dir);
}

function canWrite(dir: string, tag: string, now: number): boolean {
    const probe = tempPath(dir, 'claim', tag);
    return failureOf(() => {
        createFile(probe, '', now);
        remove(probe);
    }) === undefined;
}

/** What `body` throws, or undefined if it works. */
function failureOf(body: () => void): unknown {
    try {
        body();
        return undefined;
    } catch (error) {
        return error;
    }
}
