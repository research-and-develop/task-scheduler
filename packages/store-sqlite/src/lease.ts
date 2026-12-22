import { ErrorCode, TaskSchedulerError, type LeaseRequest } from '@research-and-develop/task-scheduler';

/** The lease row: who holds the store and when it last renewed (epoch ms, on the holder's clock). */
export interface Lease {
    readonly owner: string;
    readonly renewedAt: number;
    /** The `expiresAfterMs` the holder asked for, if stored. */
    readonly expiresAfterMs?: number;
}

/** The longest stored expiry that counts, so a damaged value can't lock the store for good. */
const MAX_EXPIRES_MS = 3_600_000;

/** How long the lease lasts unrenewed: what its holder asked for or what this scheduler asks for, the longer. */
function lastsMs({ expiresAfterMs: held = 0 }: Lease, request: LeaseRequest): number {
    return Math.max(held <= MAX_EXPIRES_MS ? held : 0, request.expiresAfterMs);
}

/**
 * Live while renewed less than `expiresAfterMs` ago (the holder's or the request's, the longer), on the scheduler's
 * `now`. A `renewedAt` further ahead of `now` than that (a clock set back since) counts as expired. The same rules
 * as every store in core; `storeContract` checks them.
 */
function isLive(lease: Lease, request: LeaseRequest): boolean {
    const age = request.now - lease.renewedAt;
    const lasts = lastsMs(lease, request);
    return age < lasts && -age <= lasts;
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
    const expires = new Date(lease.renewedAt + lastsMs(lease, request)).toISOString();
    return new TaskSchedulerError(
        ErrorCode.STORE_LOCKED,
        `${location} is held by ${lease.owner}, renewed ${ago}s ago; its lease expires at ${expires} unless renewed`
    );
}
