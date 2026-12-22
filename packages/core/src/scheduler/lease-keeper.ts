import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import { isLocked } from '../store/lease.ts';
import type { LeaseRequest, StateStore, StoreClaim } from '../store/store.ts';
import type { Timer } from '../time/clock.ts';
import type { SchedulerContext } from './context.ts';
import { LEASE_EXPIRES_MS, LeaseRenewal } from './lease-renewal.ts';
import { noAnswer, settlesWithin, STORE_ANSWER_MS } from './settles-within.ts';

/** While another scheduler holds the store, `start()` tries again this often. */
export const CLAIM_RETRY_MS = 10_000;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * One scheduler's hold on a state store: claiming it (waiting up to `claimTimeout` while another
 * scheduler holds it), keeping it renewed (`LeaseRenewal`), and giving it back. When the lease is lost it
 * calls `onLost` once.
 */
export class LeaseKeeper {
    /** `<host>:<pid>:<random>`: unique per scheduler, and says where the holder runs. */
    readonly owner = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
    readonly #ctx: SchedulerContext;
    readonly #store: StateStore;
    readonly #claimTimeoutMs: number;
    readonly #renewal: LeaseRenewal;
    #held = false;
    #cancelled = false;
    #wait: { readonly timer: Timer; readonly resume: () => void } | undefined;

    constructor(ctx: SchedulerContext, store: StateStore, claimTimeoutMs: number, onLost: (cause: unknown) => void) {
        this.#ctx = ctx;
        this.#store = store;
        this.#claimTimeoutMs = claimTimeoutMs;
        this.#renewal = new LeaseRenewal({
            ctx,
            store,
            request: () => this.request(),
            onLost: cause => {
                this.drop();
                onLost(cause);
            }
        });
    }

    get held(): boolean {
        return this.#held;
    }

    request(): LeaseRequest {
        return { owner: this.owner, now: this.#ctx.options.clock.now(), expiresAfterMs: LEASE_EXPIRES_MS };
    }

    /**
     * Takes the lease. While another scheduler holds it, logs once and tries again every CLAIM_RETRY_MS
     * until `claimTimeout`, then rejects with STORE_LOCKED. Other errors (STORE_INVALID, I/O) reject at once.
     */
    async claim(): Promise<StoreClaim> {
        const { clock } = this.#ctx.options;
        this.#cancelled = false; // a start that failed may be tried again
        const deadline = clock.now() + this.#claimTimeoutMs;
        const maxTries = Math.ceil(this.#claimTimeoutMs / CLAIM_RETRY_MS) + 2;
        let waiting = false;
        for (let tries = 0; tries < maxTries; tries++) {
            this.#checkCancelled();
            const request = this.request();
            let claim: StoreClaim;
            try {
                claim = await this.#store.claim(request);
            } catch (error) {
                if (!isLocked(error)) throw error;
                if (clock.now() >= deadline) {
                    throw new TaskSchedulerError(
                        ErrorCode.STORE_LOCKED,
                        `gave up after waiting ${this.#claimTimeoutMs} ms (claimTimeout) for the store: ${messageOf(error)}`,
                        { cause: error }
                    );
                }
                if (!waiting) {
                    waiting = true;
                    this.#ctx.log('info', `waiting for the store: ${messageOf(error)}`);
                }
                await this.#sleepUntil(Math.min(clock.now() + CLAIM_RETRY_MS, deadline));
                continue;
            }
            this.#held = true;
            this.#renewal.claimed(request.now);
            if (this.#cancelled) {
                await this.release();
                this.#checkCancelled();
            }
            return claim;
        }
        throw new TaskSchedulerError(ErrorCode.STORE_LOCKED, `gave up waiting for the store after ${maxTries} tries`);
    }

    /** `stop()` while claiming: stop waiting, and give back a lease that arrives anyway. `claim()` rejects. */
    cancelClaim(): void {
        this.#cancelled = true;
        this.#wait?.timer.cancel();
        this.#wait?.resume();
    }

    startRenewing(): void {
        this.#renewal.start();
    }

    /** Calls `body` while the lease can be relied on: at once, or after a renewal. Dropped if the lease is lost. */
    whenFresh(body: () => void): void {
        this.#renewal.whenFresh(body);
    }

    /** Stops renewing without giving the lease back: after fencing, or a simulated crash. */
    drop(): void {
        this.#held = false;
        this.cancelClaim();
        this.#renewal.stop();
    }

    /** Gives the lease back. A failure is reported; the lease then expires on its own. */
    async release(): Promise<void> {
        if (!this.#held) return;
        this.drop();
        try {
            const releasing = Promise.resolve(this.#store.release(this.owner));
            if (!(await settlesWithin(this.#ctx.options.clock, STORE_ANSWER_MS, releasing))) throw noAnswer(STORE_ANSWER_MS);
            await releasing;
        } catch (error) {
            this.#ctx.reportError(new TaskSchedulerError(ErrorCode.INTERNAL, 'the store failed to release its lease', { cause: error }));
        }
    }

    #checkCancelled(): void {
        if (this.#cancelled) {
            throw new TaskSchedulerError(ErrorCode.INVALID_STATE, 'stop() was called while start() was claiming the store');
        }
    }

    #sleepUntil(at: number): Promise<void> {
        return new Promise(resolve => {
            const resume = () => {
                this.#wait = undefined;
                resolve();
            };
            this.#wait = { timer: this.#ctx.options.clock.setTimer(at, resume), resume };
        });
    }
}
