import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { SchedulerContext } from './context.ts';

export interface SettledOptions {
    /** Gives up waiting: the promise rejects with the signal's reason. */
    readonly signal?: AbortSignal;
}

interface Waiter {
    resolve(): void;
    detach(): void;
}

/**
 * What `settled()` waits for: a running scheduler with no attempt in progress, and no run waiting for a
 * slot, in a queue or as a retry, in any task. Future schedule timers and half-collected fan-in joins
 * don't count; a removed task has nothing pending left, because `remove()` drops it.
 */
export function nothingPending(ctx: SchedulerContext, attemptsInProgress: number): boolean {
    return (
        ctx.isRunning() &&
        attemptsInProgress === 0 &&
        ctx.registry.all().every(runtime => runtime.waiting === 0 && runtime.queue.length === 0 && runtime.retries.size === 0)
    );
}

/** Reads `settled()` options. Throws INVALID_ARGUMENT for a non-object or a `signal` that isn't an AbortSignal. */
export function parseSettledOptions(options: unknown): AbortSignal | undefined {
    if (options === undefined) return undefined;
    if (typeof options !== 'object' || options === null || Array.isArray(options)) {
        throw new TaskSchedulerError(ErrorCode.INVALID_ARGUMENT, `settled() options must be an object like { signal }, got ${JSON.stringify(options)}`);
    }
    const unknown = Object.keys(options).filter(key => key !== 'signal');
    if (unknown.length > 0) {
        throw new TaskSchedulerError(ErrorCode.INVALID_ARGUMENT, `unknown settled() option ${unknown.map(key => `"${key}"`).join(', ')}; use "signal"`);
    }
    const { signal } = options as SettledOptions;
    if (signal !== undefined && !(signal instanceof AbortSignal)) {
        throw new TaskSchedulerError(ErrorCode.INVALID_ARGUMENT, '"signal" must be an AbortSignal');
    }
    return signal;
}

/** Waits for `promise`, or rejects with the signal's reason if it aborts first. */
export function abortable(promise: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
    if (signal === undefined) return promise;
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(
            () => {
                signal.removeEventListener('abort', onAbort);
                resolve();
            },
            error => {
                signal.removeEventListener('abort', onAbort);
                reject(error);
            }
        );
    });
}

/**
 * The promises behind `settled()`. Whoever changes a counter of pending work calls `poke()`; when
 * `isSettled()` then holds, every waiter resolves. Pokes are cheap when nobody waits.
 */
export class SettledWaiters {
    readonly #waiters = new Set<Waiter>();
    readonly #isSettled: () => boolean;

    constructor(isSettled: () => boolean) {
        this.#isSettled = isSettled;
    }

    /** Resolves once settled (at once if it already is), or rejects when `signal` aborts. */
    wait(signal?: AbortSignal): Promise<void> {
        if (signal?.aborted) return Promise.reject(signal.reason);
        if (this.#isSettled()) return Promise.resolve();
        return new Promise<void>((resolve, reject) => {
            const onAbort = () => {
                this.#waiters.delete(waiter);
                reject(signal?.reason);
            };
            const waiter: Waiter = {
                resolve,
                detach: () => signal?.removeEventListener('abort', onAbort)
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            this.#waiters.add(waiter);
        });
    }

    poke(): void {
        if (this.#waiters.size > 0 && this.#isSettled()) {
            this.releaseAll();
        }
    }

    /** Resolves every waiter, settled or not (the end of `stop()`). */
    releaseAll(): void {
        for (const waiter of this.#waiters) {
            waiter.detach();
            waiter.resolve();
        }
        this.#waiters.clear();
    }
}
