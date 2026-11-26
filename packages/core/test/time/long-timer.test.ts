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
