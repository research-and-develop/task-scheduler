import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { LeaseRequest, StateStore, StoreClaim } from '../store/store.ts';
import type { Timer } from '../time/clock.ts';
import type { SchedulerContext } from './context.ts';

/** How often the holder renews its lease. */
export const RENEW_EVERY_MS = 10_000;
/** A lease not renewed for this long is free to take. */
export const LEASE_EXPIRES_MS = 30_000;
/** No successful renewal for this long: fence before anyone can take over (expiry minus one renewal). */
export const FENCE_AFTER_MS = LEASE_EXPIRES_MS - RENEW_EVERY_MS;
/** While another scheduler holds the store, `start()` tries again this often. */
export const CLAIM_RETRY_MS = 10_000;

const isLocked = (error: unknown) => (error as { code?: unknown } | null)?.code === ErrorCode.STORE_LOCKED;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * One scheduler's hold on a state store: claiming it (waiting up to `claimTimeout` while another
 * scheduler holds it), renewing it on a timer, and giving it back. When the lease is lost (another
 * owner took it, or no renewal succeeded for FENCE_AFTER_MS) it calls `onLost` once.
 */
export class LeaseKeeper {
    /** `<host>:<pid>:<random>`: unique per scheduler, and says where the holder runs. */
    readonly owner = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
    readonly #ctx: SchedulerContext;
    readonly #store: StateStore;
    readonly #claimTimeoutMs: number;
    readonly #onLost: (cause: unknown) => void;
    #held = false;
    #cancelled = false;
    #wait: { readonly timer: Timer; readonly resume: () => void } | undefined;
    #renewTimer: Timer | undefined;
    #renewing = false;
    #lastRenewed = 0;
    #renewError: string | undefined;

    constructor(ctx: SchedulerContext, store: StateStore, claimTimeoutMs: number, onLost: (cause: unknown) => void) {
        this.#ctx = ctx;
        this.#store = store;
        this.#claimTimeoutMs = claimTimeoutMs;
        this.#onLost = onLost;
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
            let claim: StoreClaim;
            try {
                claim = await this.#store.claim(this.request());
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
            this.#lastRenewed = clock.now();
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

    /** Starts renewing every RENEW_EVERY_MS. The timer doesn't keep Node alive by itself. */
    startRenewing(): void {
        if (this.#held && this.#renewTimer === undefined) this.#armRenewal();
    }

    /** Stops renewing without giving the lease back: after fencing, or a simulated crash. */
    drop(): void {
        this.#held = false;
        this.cancelClaim();
        this.#renewTimer?.cancel();
        this.#renewTimer = undefined;
    }

    /** Gives the lease back. A failure is reported; the lease then expires on its own. */
    async release(): Promise<void> {
        if (!this.#held) return;
        this.drop();
        try {
            await this.#store.release(this.owner);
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

    #armRenewal(): void {
        const { clock } = this.#ctx.options;
        this.#renewTimer = clock.setTimer(clock.now() + RENEW_EVERY_MS, () => void this.#renew(), { unref: true });
    }

    async #renew(): Promise<void> {
        this.#renewTimer = undefined;
        if (!this.#held) return;
        const now = this.#ctx.options.clock.now();
        if (now - this.#lastRenewed >= FENCE_AFTER_MS) {
            this.#lose(new TaskSchedulerError(ErrorCode.STORE_LOCKED, `no lease renewal succeeded for ${FENCE_AFTER_MS / 1000}s`));
            return;
        }
        this.#armRenewal();
        if (this.#renewing) return;
        this.#renewing = true;
        try {
            await this.#store.renew(this.request());
            this.#lastRenewed = now;
            this.#renewError = undefined;
        } catch (error) {
            if (isLocked(error)) {
                this.#lose(error);
            } else if (messageOf(error) !== this.#renewError) {
                this.#renewError = messageOf(error);
                this.#ctx.reportError(
                    new TaskSchedulerError(ErrorCode.INTERNAL, 'the store failed to renew the lease; trying again', { cause: error })
                );
            }
        } finally {
            this.#renewing = false;
        }
    }

    #lose(cause: unknown): void {
        if (!this.#held) return;
        this.drop();
        this.#onLost(cause);
    }
}
