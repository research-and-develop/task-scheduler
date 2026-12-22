import { hostname } from 'node:os';
import { invalidFile, parseJson, readFile } from './file-io.ts';
import { touch, writeAtomic, type WriteOptions } from './file-write.ts';
import type { Lease } from './lease.ts';

/** Marks `lease.json` as this store's. */
export const LEASE_FORMAT = 'task-scheduler/file-store-lease';
export const LEASE_VERSION = 1;
/** The longest `expiresAfterMs` a lease can carry, so a damaged one can't lock the store for good. */
const MAX_EXPIRES_MS = 3_600_000;

/**
 * `lease.json`: who holds the store, and the epoch its saves are written under. When it was last renewed is the
 * file's modification time, so a renewal sets that time and rewrites nothing.
 *
 * Every version of the store must be able to read every other's lease, or a rolling deploy would crash instead of
 * wait. So `format`, `owner`, `epoch`, `expiresAfterMs` and the modification time never change meaning, a higher
 * `version` is read for those alone, and the other fields are for people.
 */
export interface FileLease extends Lease {
    readonly expiresAfterMs: number;
    /** Grows by one at every claim, so `state.json` can tell an older holder's late save from the current one's. */
    readonly epoch: number;
    /** New at every claim: tells the lease this store wrote from one written over it. Empty if a lease has none. */
    readonly nonce: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

const FIX = 'delete it (with the scheduler stopped); it holds no task state';

/** The lease in `path`, or undefined if there is none. A malformed one is STORE_INVALID. */
export function readLease(path: string): FileLease | undefined {
    const file = readFile(path);
    if (file === undefined) return undefined;
    const value = parseJson(path, file.bytes, FIX);
    if (!isObject(value) || value.format !== LEASE_FORMAT) {
        throw invalidFile(path, `isn't a lease (it needs "format": "${LEASE_FORMAT}")`, FIX);
    }
    const { owner, epoch, expiresAfterMs, nonce } = value;
    if (typeof owner !== 'string' || !isCount(epoch) || !isCount(expiresAfterMs) || expiresAfterMs === 0 || expiresAfterMs > MAX_EXPIRES_MS) {
        throw invalidFile(path, "isn't a lease (its owner, epoch or expiresAfterMs is missing or wrong)", FIX);
    }
    return { owner, epoch, expiresAfterMs, nonce: typeof nonce === 'string' ? nonce : '', renewedAt: file.modifiedMs };
}

/** Writes the lease through a temp file and a rename; the file arrives with `renewedAt` as its modification time. */
export function writeLease(path: string, temp: string, lease: FileLease, options: Pick<WriteOptions, 'flush' | 'check'>): void {
    const { owner, epoch, expiresAfterMs, nonce, renewedAt } = lease;
    const doc = {
        format: LEASE_FORMAT,
        version: LEASE_VERSION,
        owner,
        host: hostname(),
        pid: process.pid,
        epoch,
        nonce,
        expiresAfterMs,
        claimedAt: new Date(renewedAt).toISOString()
    };
    writeAtomic(path, temp, `${JSON.stringify(doc, null, 2)}\n`, { ...options, modifiedMs: renewedAt });
}

/** Renews the lease: sets the file's modification time to `renewedAt`. Does nothing if there is no lease. */
export function renewLease(path: string, renewedAt: number): void {
    touch(path, renewedAt);
}
