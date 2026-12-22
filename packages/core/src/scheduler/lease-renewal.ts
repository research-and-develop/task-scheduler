import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import { isLocked } from '../store/lease.ts';
import type { LeaseRequest, StateStore } from '../store/store.ts';
import type { Timer } from '../time/clock.ts';
import type { SchedulerContext } from './context.ts';

/** How often the holder renews its lease. */
export const RENEW_EVERY_MS = 10_000;
/** A lease not renewed for this long is free to take. */
export const LEASE_EXPIRES_MS = 30_000;
/** A lease not renewed for this long is stale: renew it before relying on it. Expiry minus one renewal. */
export const STALE_AFTER_MS = LEASE_EXPIRES_MS - RENEW_EVERY_MS;
/** A renewal that takes longer than this counts as failed (it may still arrive late). */
export const RENEW_DEADLINE_MS = 5_000;
/** The second try of a renewal that failed on a stale lease comes this much later. */
export const RENEW_RETRY_MS = 1_000;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** One renewal in progress, its second try included. */
interface Attempt {
    readonly startedAt: number;
    /** `#elapsedMs` when it started. */
    readonly elapsedMs: number;
    deadline?: Timer;
    retry?: Timer;
    overdue: boolean;
    extended: boolean;
}

export interface LeaseRenewalDeps {
    readonly ctx: SchedulerContext;
    readonly store: Pick<StateStore, 'renew'>;
    readonly request: () => LeaseRequest;
    /** The lease is lost, or can't be relied on any more. Called once. */
    readonly onLost: (cause: unknown) => void;
}

/**
 * Keeps a claimed lease renewed, and says whether it can be relied on.
 *
 * The lease is **stale** once no renewal succeeded for STALE_AFTER_MS, by the wall clock or by elapsed time (whichever
 * says longer), or if the wall clock is before the last success. A clock step then can't hide a dead store. Being
 * stale alone proves nothing: after a sleep or a blocked event loop, the next tick just renews, which works as long as
 * nobody took over. The lease counts as lost only when
 * 1. a renewal finds that another scheduler has it,
 * 2. a renewal fails twice, or misses its deadline, while the lease is stale, or
 * 3. a tick finds the lease stale and a renewal already past its deadline (a store that hangs).
 */
export class LeaseRenewal {
    readonly #deps: LeaseRenewalDeps;
    #active = false;
    /** The `now` of the last request that succeeded: the claim, then each renewal. */
    #lastSuccess = 0;
    /** Elapsed time since then, counted in ticks, since a `Clock` only tells the wall time. */
    #elapsedMs = 0;
    #tick: Timer | undefined;
    #attempt: Attempt | undefined;
    #waiting: (() => void)[] = [];
    #reported: string | undefined;

    constructor(deps: LeaseRenewalDeps) {
        this.#deps = deps;
    }

    /** The store was claimed by a request made at `at`. */
    claimed(at: number): void {
        this.#lastSuccess = at;
        this.#elapsedMs = 0;
        this.#reported = undefined;
        this.#active = true;
    }

    /** Starts renewing every RENEW_EVERY_MS. The timers don't keep Node alive by themselves. */
    start(): void {
        if (!this.#active || this.#tick !== undefined) return;
        // Counted from the claim's request: a claim that took long has used up part of the lease already.
        const age = Math.max(0, this.#now() - this.#lastSuccess);
        this.#armTick(Math.max(0, RENEW_EVERY_MS - age));
    }

    /** Stops renewing and forgets what waits for a fresh lease. An answer that still arrives is ignored. */
    stop(): void {
        this.#active = false;
        this.#tick?.cancel();
        this.#tick = undefined;
        this.#endAttempt();
        this.#waiting = [];
    }

    /**
     * Calls `body` at once while the lease is fresh. On a stale lease it renews first (at once too, if the store is
     * synchronous), then calls it; if the lease turns out lost, `body` is dropped.
     */
    whenFresh(body: () => void): void {
        if (!this.#active || !this.#isStale()) {
            body();
            return;
        }
        this.#waiting.push(body);
        if (this.#attempt === undefined) this.#begin();
    }

    #now(): number {
        return this.#deps.ctx.options.clock.now();
    }

    #isStale(): boolean {
        const age = this.#now() - this.#lastSuccess;
        return age < 0 || Math.max(age, this.#elapsedMs) >= STALE_AFTER_MS;
    }

    /** Housekeeping timers keep their pace when the wall clock is set, and never keep Node alive. */
    #timer(delayMs: number, callback: () => void): Timer {
        const { clock } = this.#deps.ctx.options;
        return clock.setTimer(clock.now() + delayMs, callback, { unref: true, elapsed: true });
    }

    #armTick(delayMs = RENEW_EVERY_MS): void {
        this.#tick?.cancel();
        this.#tick = this.#timer(delayMs, () => {
            this.#elapsedMs += RENEW_EVERY_MS;
            if (this.#attempt === undefined) {
                this.#begin();
                return;
            }
            this.#armTick();
            if (this.#attempt.overdue && this.#isStale()) this.#lose();
        });
    }

    /** Starts a renewal. The next tick is counted from here, so `#elapsedMs` stays right for one started in between. */
    #begin(): void {
        this.#armTick();
        this.#attempt = { startedAt: this.#now(), elapsedMs: this.#elapsedMs, overdue: false, extended: false };
        this.#try(this.#attempt);
    }

    #try(attempt: Attempt): void {
        const request = this.#deps.request();
        let pending: void | Promise<void>;
        try {
            pending = this.#deps.store.renew(request);
        } catch (error) {
            this.#failed(attempt, error);
            return;
        }
        if (pending === undefined) {
            this.#succeeded(attempt, request);
            return;
        }
        attempt.deadline ??= this.#timer(RENEW_DEADLINE_MS, () => this.#missedDeadline(attempt));
        Promise.resolve(pending).then(
            () => this.#succeeded(attempt, request),
            (error: unknown) => this.#failed(attempt, error)
        );
    }

    #succeeded(attempt: Attempt, request: LeaseRequest): void {
        if (this.#attempt !== attempt) return;
        this.#lastSuccess = request.now;
        this.#elapsedMs -= attempt.elapsedMs;
        this.#reported = undefined;
        this.#endAttempt();
        this.#releaseWaiting();
    }

    #failed(attempt: Attempt, error: unknown): void {
        if (this.#attempt !== attempt) return;
        if (isLocked(error)) {
            this.#lose(error);
            return;
        }
        this.#report(error);
        if (!this.#isStale()) {
            // The next tick tries again, and the lease is still good until then.
            this.#endAttempt();
            this.#releaseWaiting();
        } else if (attempt.retry === undefined && !attempt.overdue) {
            attempt.retry = this.#timer(RENEW_RETRY_MS, () => this.#try(attempt));
        } else {
            this.#lose(error);
        }
    }

    #missedDeadline(attempt: Attempt): void {
        const late = this.#now() - attempt.startedAt - RENEW_DEADLINE_MS;
        if (late >= RENEW_RETRY_MS && !attempt.extended) {
            // This process slept while it waited. The answer may be right behind this timer.
            attempt.extended = true;
            attempt.deadline = this.#timer(RENEW_DEADLINE_MS, () => this.#missedDeadline(attempt));
            return;
        }
        attempt.overdue = true;
        if (this.#isStale()) this.#lose();
    }

    #endAttempt(): void {
        this.#attempt?.deadline?.cancel();
        this.#attempt?.retry?.cancel();
        this.#attempt = undefined;
    }

    #releaseWaiting(): void {
        if (this.#waiting.length === 0) return;
        if (this.#isStale()) {
            // An answer that took very long to arrive: it says nothing about now.
            this.#begin();
            return;
        }
        for (const body of this.#waiting.splice(0)) {
            try {
                body();
            } catch (error) {
                this.#deps.ctx.reportError(error);
            }
        }
    }

    /** Once per distinct error in a row. */
    #report(error: unknown): void {
        const message = messageOf(error);
        if (message === this.#reported) return;
        this.#reported = message;
        this.#deps.ctx.reportError(
            new TaskSchedulerError(ErrorCode.INTERNAL, 'the store failed to renew the lease; trying again', { cause: error })
        );
    }

    /** `cause`: STORE_LOCKED from the store, or what the last renewal failed with. */
    #lose(cause?: unknown): void {
        const seconds = Math.round(Math.max(this.#now() - this.#lastSuccess, this.#elapsedMs) / 1000);
        this.stop();
        this.#deps.onLost(
            isLocked(cause)
                ? cause
                : new TaskSchedulerError(ErrorCode.STORE_LOCKED, `no lease renewal succeeded for ${seconds}s`, { cause })
        );
    }
}
