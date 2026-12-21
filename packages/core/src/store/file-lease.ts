import { hostname } from 'node:os';
import { invalidFile, readJson, writeAtomic } from './file-io.ts';
import type { Lease } from './lease.ts';

/** `lease.json`: who holds the store, where it runs, and the epoch its saves are written under. */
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
    const value = readJson(path);
    if (value === undefined) return undefined;
    if (
        !isObject(value) ||
        typeof value.owner !== 'string' ||
        typeof value.host !== 'string' ||
        !isCount(value.pid) ||
        !Number.isFinite(value.renewedAt) ||
        !isCount(value.epoch)
    ) {
        throw invalidFile(path, "isn't a lease (it needs owner, host, pid, renewedAt and epoch)");
    }
    return { owner: value.owner, host: value.host, pid: value.pid, renewedAt: value.renewedAt as number, epoch: value.epoch };
}

/** A new lease for `owner`, written by this process. */
export function newLease(owner: string, renewedAt: number, epoch: number): FileLease {
    return { owner, host: hostname(), pid: process.pid, renewedAt, epoch };
}

/** Writes the lease through a temp file and a rename. */
export function writeLease(path: string, temp: string, lease: FileLease): void {
    writeAtomic(path, temp, `${JSON.stringify(lease, null, 2)}\n`);
}
