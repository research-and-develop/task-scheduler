import { hostname } from 'node:os';
import { invalidFile, parseJson, readFile, touch, writeAtomic, type WriteOptions } from './file-io.ts';
import type { Lease } from './lease.ts';

/**
 * `lease.json`: who holds the store, where it runs, and the epoch its saves are written under. When it was
 * last renewed is the file's modification time, so a renewal sets that time and rewrites nothing.
 */
export interface FileLease extends Lease {
    readonly host: string;
    readonly pid: number;
    /** Grows by one at every claim, so `state.json` can tell an older holder's late save from the current one's. */
    readonly epoch: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** The lease in `path`, or undefined if there is none. A malformed one is STORE_INVALID. */
export function readLease(path: string): FileLease | undefined {
    const file = readFile(path);
    if (file === undefined) return undefined;
    const value = parseJson(path, file.bytes);
    if (!isObject(value) || typeof value.owner !== 'string' || typeof value.host !== 'string' || !isCount(value.pid) || !isCount(value.epoch)) {
        throw invalidFile(path, "isn't a lease (it needs owner, host, pid and epoch)");
    }
    return { owner: value.owner, host: value.host, pid: value.pid, epoch: value.epoch, renewedAt: file.modifiedMs };
}

/** A new lease for `owner`, written by this process. */
export function newLease(owner: string, renewedAt: number, epoch: number): FileLease {
    return { owner, host: hostname(), pid: process.pid, renewedAt, epoch };
}

/** Writes the lease through a temp file and a rename; the file arrives with `renewedAt` as its modification time. */
export function writeLease(path: string, temp: string, lease: FileLease, flush: boolean): void {
    const { owner, host, pid, epoch, renewedAt } = lease;
    const text = `${JSON.stringify({ owner, host, pid, epoch, claimedAt: new Date(renewedAt).toISOString() }, null, 2)}\n`;
    const options: WriteOptions = { flush, modifiedMs: renewedAt };
    writeAtomic(path, temp, text, options);
}

/** Renews the lease: sets the file's modification time to `renewedAt`. */
export function renewLease(path: string, renewedAt: number): void {
    touch(path, renewedAt);
}
