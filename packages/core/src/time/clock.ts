import { setLongTimer, type Timer } from './long-timer.ts';

export type { Timer } from './long-timer.ts';

/**
 * Where the scheduler gets the time from and how it waits.
 * The real one is `systemClock()`; tests use `createFakeClock()` from `/testing`.
 */
export interface Clock {
    /** Current time in epoch milliseconds. */
    now(): number;
    /**
     * Calls `callback` once at epoch-ms `at` (any distance ahead), never before it. With `elapsed`, it calls it once
     * `at - now()` (taken when the timer is set) has passed, even if the clock is set back or forward meanwhile.
     */
    setTimer(at: number, callback: () => void, options?: TimerOptions): Timer;
}

export interface TimerOptions {
    /**
     * Don't keep the process alive just for this timer: for housekeeping that should never be the
     * reason Node keeps running. A clock without a process to keep alive (the fake clock) ignores it.
     */
    unref?: boolean;
    /**
     * Fire after `at - now()` of elapsed time, taken when the timer is set, whatever happens to the wall clock
     * meanwhile (an NTP correction, a manual change). For housekeeping that must keep its pace, like lease renewals.
     * A custom clock that ignores it still works, but its timers move with the wall clock.
     */
    elapsed?: boolean;
}

export interface SystemClockOptions {
    /** Let the process exit while timers are pending. Default `false`: a running scheduler keeps Node alive. */
    unref?: boolean;
}

export function systemClock(options: SystemClockOptions = {}): Clock {
    const now = () => Date.now();
    return {
        now,
        setTimer: (at, callback, timer) =>
            setLongTimer(at, callback, {
                now,
                unref: (options.unref ?? false) || (timer?.unref ?? false),
                elapsed: timer?.elapsed ?? false
            })
    };
}
