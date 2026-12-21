import { ErrorCode, TaskSchedulerError, type LeaseRequest } from '@research-and-develop/task-scheduler';

/** The lease row: who holds the store and when it last renewed (epoch ms, on the holder's clock). */
export interface Lease {
    readonly owner: string;
    readonly renewedAt: number;
}

/**
 * Live while renewed less than `expiresAfterMs` ago, on the scheduler's `now`. A `renewedAt` more than
 * `expiresAfterMs` ahead of `now` (a clock set back since) counts as expired. The same rules as every store
 * in core; `storeContract` checks them.
 */
function isLive(lease: Lease, request: LeaseRequest): boolean {
    const age = request.now - lease.renewedAt;
    return age < request.expiresAfterMs && -age <= request.expiresAfterMs;
}

/** Whether `request.owner` may take the lease: it's free, expired or already theirs. */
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
