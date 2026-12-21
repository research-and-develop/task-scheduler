import { setLongTimer, type Timer } from './long-timer.ts';

export type { Timer } from './long-timer.ts';

/**
 * Where the scheduler gets the time from and how it waits.
 * The real one is `systemClock()`; tests use `createFakeClock()` from `/testing`.
 */
export interface Clock {
    /** Current time in epoch milliseconds. */
    now(): number;
    /** Calls `callback` once at epoch-ms `at` (any distance ahead), never before it. */
    setTimer(at: number, callback: () => void, options?: TimerOptions): Timer;
}

export interface TimerOptions {
    /**
     * Don't keep the process alive just for this timer: for housekeeping that should never be the
     * reason Node keeps running. A clock without a process to keep alive (the fake clock) ignores it.
     */
    unref?: boolean;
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
            setLongTimer(at, callback, { now, unref: (options.unref ?? false) || (timer?.unref ?? false) })
    };
}
