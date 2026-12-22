/** The largest delay `setTimeout` accepts; longer delays overflow and fire immediately. */
export const MAX_TIMER_DELAY = 2 ** 31 - 1;

export interface Timer {
    /** Prevents the callback from running. Safe to call more than once, or after it ran. */
    cancel(): void;
}

export interface LongTimerOptions {
    now: () => number;
    /** Don't keep the Node.js process alive just for this timer. */
    unref?: boolean;
    /**
     * Wait `at - now()` (taken once, when the timer is set) of elapsed time, and don't re-check the clock: a
     * clock set back or forward meanwhile doesn't move the timer.
     */
    elapsed?: boolean;
}

/**
 * Runs `callback` once at epoch-ms `at`, for any distance into the future.
 * Waits in chunks of at most MAX_TIMER_DELAY and re-checks the clock on every wake,
 * so it never fires early, even after the machine slept or the clock jumped.
 * With `elapsed`, it waits the delay alone, whatever the clock does.
 */
export function setLongTimer(at: number, callback: () => void, options: LongTimerOptions): Timer {
    let handle: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    /** Elapsed time still to wait (for `elapsed`). */
    let left = at - options.now();

    const wait = (delay: number) => {
        const chunk = Math.min(Math.max(delay, 0), MAX_TIMER_DELAY);
        handle = setTimeout(() => wake(chunk), chunk);
        if (options.unref) {
            handle.unref();
        }
    };

    const wake = (waited: number) => {
        handle = undefined;
        if (done) {
            return;
        }
        left -= waited;
        const remaining = options.elapsed ? left : at - options.now();
        if (remaining > 0) {
            wait(remaining);
            return;
        }
        done = true;
        callback();
    };

    wait(left);

    return {
        cancel() {
            done = true;
            if (handle !== undefined) {
                clearTimeout(handle);
                handle = undefined;
            }
        }
    };
}
