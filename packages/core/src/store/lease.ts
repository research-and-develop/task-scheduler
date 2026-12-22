import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { LeaseRequest } from './store.ts';

/** A store's record of who holds its lease. */
export interface Lease {
    readonly owner: string;
    /** Epoch ms, on the holder's clock. */
    readonly renewedAt: number;
    /** The `expiresAfterMs` the holder asked for. */
    readonly expiresAfterMs: number;
}

/**
 * How long the lease lasts unrenewed: what its holder asked for or what this scheduler asks for, whichever is
 * longer. Two versions of the scheduler with different timings then agree not to take over too early.
 */
const lastsMs = (lease: Lease, request: LeaseRequest) => Math.max(lease.expiresAfterMs, request.expiresAfterMs);

/**
 * The lease rules every store shares, decided on the scheduler's `now`: live while renewed less than
 * `expiresAfterMs` ago (the holder's or the request's, the longer). A `renewedAt` further ahead of `now` than
 * that (a clock set back since it was written) counts as expired, so it can't lock everyone out until the clock
 * catches up.
 */
export function isLive(lease: Lease | undefined, request: LeaseRequest): lease is Lease {
    if (lease === undefined) return false;
    const age = request.now - lease.renewedAt;
    const lasts = lastsMs(lease, request);
    return age < lasts && -age <= lasts;
}

/** Whether `request.owner` may take the lease: it's free, expired, or already theirs. */
export function mayClaim(lease: Lease | undefined, request: LeaseRequest): boolean {
    return lease === undefined || lease.owner === request.owner || !isLive(lease, request);
}

/** Whether a store refused because this scheduler doesn't hold its lease. By code, so any copy of core's error fits. */
export const isLocked = (error: unknown) => (error as { code?: unknown } | null)?.code === ErrorCode.STORE_LOCKED;

/** STORE_LOCKED, naming the holder, when it last renewed and when its lease expires. */
export function lockedError(lease: Lease | undefined, request: LeaseRequest, location: string): TaskSchedulerError {
    if (lease === undefined) {
        return new TaskSchedulerError(ErrorCode.STORE_LOCKED, `${location}: this scheduler doesn't hold the lease`);
    }
    const ago = Math.max(0, Math.round((request.now - lease.renewedAt) / 1000));
    const expires = new Date(lease.renewedAt + lastsMs(lease, request)).toISOString();
    return new TaskSchedulerError(
        ErrorCode.STORE_LOCKED,
        `${location} is held by ${lease.owner}, renewed ${ago}s ago; its lease expires at ${expires} unless renewed`
    );
}
