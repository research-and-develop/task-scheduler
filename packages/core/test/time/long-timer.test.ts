import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { systemClock } from '../../src/time/clock.ts';
import { MAX_TIMER_DELAY, setLongTimer } from '../../src/time/long-timer.ts';

const DAY = 86_400_000;

describe('setLongTimer', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('waits 40 days (beyond the setTimeout limit) without firing early or late', () => {
        const callback = vi.fn();
        const at = Date.now() + 40 * DAY;
        setLongTimer(at, callback, { now: Date.now });

        vi.advanceTimersByTime(MAX_TIMER_DELAY); // ~24.8 days: the first chunk ends
        expect(callback).not.toHaveBeenCalled();
        vi.advanceTimersByTime(40 * DAY - MAX_TIMER_DELAY - 1);
        expect(callback).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(callback).toHaveBeenCalledTimes(1);
    });

    it('re-arms if the timer wakes before the target time', () => {
        const callback = vi.fn();
        let clockLag = 0;
        setLongTimer(Date.now() + 1000, callback, { now: () => Date.now() - clockLag });
        clockLag = 5; // from now on the clock reads 5 ms behind: setTimeout wakes "early"
        vi.advanceTimersByTime(1000);
        expect(callback).not.toHaveBeenCalled();
        vi.advanceTimersByTime(5);
        expect(callback).toHaveBeenCalledTimes(1);
    });

    it('fires a past-due timer on the next tick, not synchronously', () => {
        const callback = vi.fn();
        setLongTimer(Date.now() - 1000, callback, { now: Date.now });
        expect(callback).not.toHaveBeenCalled();
        vi.advanceTimersByTime(0);
        expect(callback).toHaveBeenCalledTimes(1);
    });

    it('can be cancelled before or after firing', () => {
        const callback = vi.fn();
        const timer = setLongTimer(Date.now() + 40 * DAY, callback, { now: Date.now });
        vi.advanceTimersByTime(30 * DAY);
        timer.cancel();
        vi.advanceTimersByTime(20 * DAY);
        expect(callback).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
        timer.cancel();
    });

    it('backs systemClock', () => {
        const clock = systemClock();
        const callback = vi.fn();
        clock.setTimer(clock.now() + 30 * DAY, callback);
        vi.advanceTimersByTime(30 * DAY);
        expect(callback).toHaveBeenCalledTimes(1);
        expect(clock.now()).toBe(Date.now());
    });
});

describe('systemClock unref', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    /** Arms a timer an hour ahead and reports whether its handle keeps the process alive. */
    const keepsAlive = (clock: ReturnType<typeof systemClock>, unref?: boolean): boolean => {
        const spy = vi.spyOn(globalThis, 'setTimeout');
        const timer = clock.setTimer(clock.now() + 3_600_000, () => {}, unref === undefined ? undefined : { unref });
        const handle = spy.mock.results[0]?.value as NodeJS.Timeout;
        const alive = handle.hasRef();
        timer.cancel();
        return alive;
    };

    it('keeps the process alive by default', () => {
        expect(keepsAlive(systemClock())).toBe(true);
        expect(keepsAlive(systemClock(), false)).toBe(true);
    });

    it('unrefs one timer when asked, or every timer with systemClock({ unref: true })', () => {
        expect(keepsAlive(systemClock(), true)).toBe(false);
        expect(keepsAlive(systemClock({ unref: true }))).toBe(false);
        expect(keepsAlive(systemClock({ unref: true }), false)).toBe(false);
    });
});
