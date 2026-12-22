import { randomUUID } from 'node:crypto';
import type { CachedFile } from './file-cache.ts';
import { claimingError, takeClaimLock } from './claim-lock.ts';
import { tempPath } from './file-io.ts';
import { writeLease, type FileLease } from './file-lease.ts';
import type { StateDoc } from './file-state.ts';
import { remove, removeLeftovers } from './file-write.ts';
import { lockedError, mayClaim } from './lease.ts';
import type { LeaseRequest } from './store.ts';

/** A release waits longer for the claim lock than a claim: a waiting scheduler may hold it while it flushes. */
const RELEASE_TRIES = 10;

/** The files a claim works on. */
export interface ClaimFiles {
    readonly dir: string;
    /** Unique per store instance, for temp file names. */
    readonly tag: string;
    readonly flush: boolean;
    readonly leasePath: string;
    readonly lease: Pick<CachedFile<FileLease>, 'get' | 'forget'>;
    readonly state: Pick<CachedFile<StateDoc>, 'get'>;
}

/** Which claim a store instance made: the lease in `lease.json` is its own only with both. */
export type LeaseIdentity = Pick<FileLease, 'owner' | 'nonce'>;

export interface Claimed {
    readonly lease: FileLease;
    /** The lease it replaced, if there was one: `release` deletes it, so its holder crashed or was killed. */
    readonly previous: FileLease | undefined;
    readonly state: StateDoc | undefined;
}

export const isLeaseOf = (lease: FileLease | undefined, { owner, nonce }: LeaseIdentity): lease is FileLease =>
    lease !== undefined && lease.owner === owner && lease.nonce === nonce;

/**
 * Claims the store. Everything happens inside the claim lock:
 * 1. read the lease and the state (after a release, only the state knows the epoch),
 * 2. decide,
 * 3. check that the lock is still ours, right before
 * 4. writing the lease with a new nonce,
 * 5. read it back: it must carry our nonce,
 * 6. check the lock once more.
 *
 * Another process that breaks our lock gets it only after step 6 passed or failed. If it passed, our lease was
 * there for the other to read, and it refuses. If it failed, we hold nothing; the lease we wrote stays, since
 * deleting it could hit a newer one, and lets us claim again or expires.
 */
export function claimLease(files: ClaimFiles, request: LeaseRequest, write = writeLease): Claimed {
    const { dir, tag, flush, leasePath } = files;
    // A scheduler waiting for a live lease doesn't need the lock, and shouldn't be in the way of the release.
    const held = files.lease.get();
    if (!mayClaim(held, request)) throw lockedError(held, request, dir);
    const lock = takeClaimLock({ dir, tag, owner: request.owner, now: request.now });
    try {
        const previous = files.lease.get();
        if (!mayClaim(previous, request)) throw lockedError(previous, request, dir);
        const state = files.state.get();
        const lease: FileLease = {
            owner: request.owner,
            nonce: randomUUID(),
            renewedAt: request.now,
            expiresAfterMs: request.expiresAfterMs,
            epoch: Math.max(previous?.epoch ?? 0, state?.epoch ?? 0) + 1
        };
        try {
            write(leasePath, tempPath(dir, 'lease', tag), lease, { flush, check: lock.check });
        } catch (error) {
            // A claimer that broke our lock also cleans up our temp file: that's a lost lock, not a failed write.
            lock.check();
            throw error;
        }
        files.lease.forget();
        if (!isLeaseOf(files.lease.get(), lease)) throw claimingError(dir);
        lock.check();
        // Nobody else can be claiming now, and a temp file of a scheduler that lost the store is better gone.
        removeLeftovers(dir);
        return { lease, previous, state };
    } finally {
        lock.release();
    }
}

/**
 * Deletes the lease if it's still the one `identity` claimed. Inside the claim lock, or it could delete the lease of
 * a scheduler that is just taking over. Throws STORE_LOCKED if the lock stays taken; the lease then expires.
 */
export function releaseLease(files: ClaimFiles, identity: LeaseIdentity, now: number): void {
    if (!isLeaseOf(files.lease.get(), identity)) return;
    const lock = takeClaimLock({ dir: files.dir, tag: files.tag, owner: identity.owner, now, tries: RELEASE_TRIES });
    try {
        if (!isLeaseOf(files.lease.get(), identity)) return;
        lock.check();
        remove(files.leasePath);
        files.lease.forget();
    } finally {
        lock.release();
    }
}
