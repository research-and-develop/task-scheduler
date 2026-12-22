import type { StoreQuery } from '../run/query.ts';
import type { RunRecord } from '../run/types.ts';

/** One page of a store's runs. `next` is there only when older matching runs exist. */
export interface StorePage {
    readonly runs: RunRecord[];
    readonly next?: string;
}

/** One task's saved state. */
export interface StoredTask {
    readonly name: string;
    /** JSON-safe; written and read by the scheduler. Stores keep it as is and never look inside. */
    readonly state: unknown;
}

/** Who asks for the lease, and when. Stores decide every lease rule on `now`, never on their own clock. */
export interface LeaseRequest {
    /** Unique per scheduler instance: its host, process id and a random part. */
    readonly owner: string;
    /** The scheduler's clock, epoch ms. */
    readonly now: number;
    /**
     * A lease not renewed for this long is free to take. Stores keep the holder's value with the lease, and use
     * the longer of the two.
     */
    readonly expiresAfterMs: number;
}

/** What a successful `claim` returns. */
export interface StoreClaim {
    readonly tasks: readonly StoredTask[];
    /** Where the data lives, for logs: a directory, a file. */
    readonly location?: string;
    /** When the previous scheduler last saved, epoch ms, if known. */
    readonly lastSavedAt?: number;
    /**
     * Set when the claim took an expired lease another owner never gave back (it crashed or was killed):
     * that owner and when it last renewed, epoch ms. The scheduler logs it as a `warn`.
     */
    readonly tookOverFrom?: { readonly owner: string; readonly renewedAt: number };
}

/**
 * Where run history goes and, for a state store, where task state is kept across restarts. Methods may be
 * async. Failures are reported as `scheduler:error` and never stop scheduling. The default is an in-memory
 * store that keeps history only.
 *
 * A **state store** also has `claim`, `renew`, `saveTasks` and `release`: all four or none. One scheduler at a
 * time holds a store's lease. A lease is live while `now - renewedAt < expiresAfterMs`, with the longer of the
 * holder's `expiresAfterMs` and the request's; one renewed further in the future than that (a clock set back)
 * counts as expired. Test a store with `storeContract` from `/testing`.
 */
export interface Store {
    /**
     * Called once per finished run. Each record gets an increasing sequence number in the order recorded.
     *
     * A state store may refuse records after its scheduler lost or released the lease, with STORE_LOCKED: the
     * scheduler then stops, as it does when a save is refused.
     */
    recordRun(run: RunRecord): void | Promise<void>;
    /**
     * Finished runs matching the query, newest recorded first, at most `query.limit`.
     *
     * Paging is by sequence (keyset): `next` is an opaque cursor the store makes and reads back, meaning
     * "the matching runs recorded before this point". It is present only when such runs exist. A cursor the
     * store can't read throws a `TaskSchedulerError` with code INVALID_ARGUMENT.
     */
    listRuns(query: StoreQuery): StorePage | Promise<StorePage>;
    /**
     * Takes the lease (missing, expired or already `request.owner`'s) and returns the saved tasks. Throws a
     * `TaskSchedulerError` with code STORE_LOCKED, naming the holder, if another owner holds a live lease.
     */
    claim?(request: LeaseRequest): StoreClaim | Promise<StoreClaim>;
    /** Renews the lease, even after it expired, as long as nobody else took it. Throws STORE_LOCKED otherwise. */
    renew?(request: LeaseRequest): void | Promise<void>;
    /**
     * Saves `put` and deletes `remove` in one atomic step: after a crash, all of it is there or none of it. A
     * name in both is kept (`put` wins). Only for the lease holder; throws STORE_LOCKED otherwise.
     * `request.now` is the save time to report as `lastSavedAt`.
     */
    saveTasks?(request: LeaseRequest, put: readonly StoredTask[], remove: readonly string[]): void | Promise<void>;
    /** Gives the lease back, so it can be claimed again at once. Does nothing if `owner` doesn't hold it. */
    release?(owner: string): void | Promise<void>;
}

/** A store with all four state methods. */
export type StateStore = Store & Required<Pick<Store, 'claim' | 'renew' | 'saveTasks' | 'release'>>;

export const STATE_METHODS = ['claim', 'renew', 'saveTasks', 'release'] as const;

/** Whether the store keeps task state. Throws a `TypeError` for a store with only some of the four methods. */
export function isStateStore(store: Store): store is StateStore {
    const present = STATE_METHODS.filter(method => typeof store[method] === 'function');
    if (present.length !== 0 && present.length !== STATE_METHODS.length) {
        throw new TypeError(
            `a store keeps task state only with all of claim, renew, saveTasks and release; this one has only ${present.join(', ')}`
        );
    }
    return present.length === STATE_METHODS.length;
}
