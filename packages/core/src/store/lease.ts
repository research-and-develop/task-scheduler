import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { LeaseRequest } from './store.ts';

/** A store's record of who holds its lease. */
export interface Lease {
    readonly owner: string;
    /** Epoch ms, on the holder's clock. */
    readonly renewedAt: number;
}

/**
 * The lease rules every store shares, decided on the scheduler's `now`: live while renewed less than
 * `expiresAfterMs` ago. A `renewedAt` more than `expiresAfterMs` ahead of `now` (a clock set back since it
 * was written) counts as expired, so it can't lock everyone out until the clock catches up.
 */
export function isLive(lease: Lease | undefined, request: LeaseRequest): lease is Lease {
    if (lease === undefined) return false;
    const age = request.now - lease.renewedAt;
    return age < request.expiresAfterMs && -age <= request.expiresAfterMs;
}

/** Whether `request.owner` may take the lease: it's free, expired, or already theirs. */
export function mayClaim(lease: Lease | undefined, request: LeaseRequest): boolean {
    return lease === undefined || lease.owner === request.owner || !isLive(lease, request);
}

/** STORE_LOCKED, naming the holder, when it last renewed and when its lease expires. */
export function lockedError(lease: Lease | undefined, request: LeaseRequest, location: string): TaskSchedulerError {
    if (lease === undefined) {
        return new TaskSchedulerError(ErrorCode.STORE_LOCKED, `${location}: this scheduler doesn't hold the lease`);
    }
    const ago = Math.round((request.now - lease.renewedAt) / 1000);
    const expires = new Date(lease.renewedAt + request.expiresAfterMs).toISOString();
    return new TaskSchedulerError(
        ErrorCode.STORE_LOCKED,
        `${location} is held by ${lease.owner}, renewed ${ago}s ago; its lease expires at ${expires} unless renewed`
    );
}
