import type { Clock, Timer, TimerOptions } from './clock.ts';
import { parseDuration, type DurationInput } from './duration.ts';

export interface FakeClock extends Clock {
    /** Moves time forward, firing due timers in order and letting async work settle after each. */
    advance(duration: DurationInput): Promise<void>;
    /** Moves time to `time` (never backwards), firing due timers on the way. */
    advanceTo(time: Date | number): Promise<void>;
    /**
     * Time passes with nothing firing on the way, as for a process that was frozen (a laptop asleep, a paused VM,
     * a long block of the event loop). Then every timer that came due fires, late, in order.
     */
    jump(duration: DurationInput): Promise<void>;
    /**
     * Sets the wall clock, either way, as an NTP correction or a manual change does. Nothing fires and no time
     * passes: a timer still waits its delay, and a wall-clock timer also waits for its time on the new clock,
     * the way `systemClock` behaves.
     */
    setTime(time: Date | number): void;
    /** Fires timers that are already due and lets pending async work settle, without moving time. */
    flush(): Promise<void>;
    /** Number of timers waiting to fire. */
    pendingTimers(): number;
}

interface PendingTimer {
    /** Wall time it was set for. */
    readonly at: number;
    /** Elapsed time at which its delay has passed. */
    readonly due: number;
    /** False for `elapsed` timers, which ignore the wall clock. */
    readonly wall: boolean;
    readonly seq: number;
    readonly callback: () => void;
}

/**
 * Guards so a self-rescheduling bug fails instead of hanging: a cap on timers firing at the
 * same instant (time not moving forward), and a generous cap on timers per advance overall.
 */
const MAX_TIMERS_AT_ONE_INSTANT = 1_000;
const MAX_TIMERS_PER_ADVANCE = 1_000_000;
const SETTLE_TURNS = 10;

const toMs = (time: Date | number) => (typeof time === 'number' ? time : time.getTime());

/**
 * A clock for tests: time moves only when told to, and timers fire in order with async work settled in between.
 * Like `systemClock`, each timer waits its delay (counted in elapsed time), and a wall-clock timer then also waits
 * until the wall clock reaches its time. While wall and elapsed time move together (`advance`), that is simply `at`.
 */
export function createFakeClock(start: Date | number = 0): FakeClock {
    let now = toMs(start);
    /** Elapsed time: moves with `advance` and `jump`, not with `setTime`. */
    let elapsed = 0;
    let seq = 0;
    const timers = new Set<PendingTimer>();

    const settle = async () => {
        for (let i = 0; i < SETTLE_TURNS; i++) {
            await new Promise<void>(resolve => setImmediate(resolve));
        }
    };

    /** The wall time at which a timer fires, if wall and elapsed time move together from here. */
    const readyAt = (timer: PendingTimer) => {
        const afterDelay = now + (timer.due - elapsed);
        return timer.wall ? Math.max(timer.at, afterDelay) : afterDelay;
    };

    const nextDue = (until: number): { timer: PendingTimer; at: number } | undefined => {
        let next: { timer: PendingTimer; at: number } | undefined;
        for (const timer of timers) {
            const at = readyAt(timer);
            if (at <= until && (next === undefined || at < next.at || (at === next.at && timer.seq < next.timer.seq))) {
                next = { timer, at };
            }
        }
        return next;
    };

    /** Fires every timer due by `target` (moving time with them), allowing `overdue` extra firings at one instant. */
    const fireUntil = async (target: number, overdue = 0) => {
        await settle();
        let sameInstant = 0;
        let fired = 0;
        for (let next = nextDue(target); next !== undefined; next = nextDue(target), fired++) {
            sameInstant = next.at <= now ? sameInstant + 1 : 0;
            if (sameInstant > MAX_TIMERS_AT_ONE_INSTANT + overdue || fired >= MAX_TIMERS_PER_ADVANCE) {
                throw new Error(
                    `too many timers fired without time moving forward (${sameInstant} at one instant, ${fired} in total); is something rescheduling itself in a loop?`
                );
            }
            timers.delete(next.timer);
            const step = Math.max(0, next.at - now);
            now += step;
            elapsed += step;
            next.timer.callback();
            await settle();
        }
        const step = Math.max(0, target - now);
        now += step;
        elapsed += step;
        await settle();
    };

    return {
        now: () => now,
        setTimer(at, callback, options?: TimerOptions): Timer {
            const timer: PendingTimer = { at, due: elapsed + (at - now), wall: options?.elapsed !== true, seq: seq++, callback };
            timers.add(timer);
            return { cancel: () => void timers.delete(timer) };
        },
        advance: duration => fireUntil(now + parseDuration(duration, 'advance')),
        advanceTo: time => fireUntil(toMs(time)),
        async jump(duration) {
            const ms = parseDuration(duration, 'jump');
            now += ms;
            elapsed += ms;
            // Everything that came due during the jump fires now, at one instant: not a loop.
            await fireUntil(now, timers.size);
        },
        setTime(time) {
            now = toMs(time);
        },
        flush: () => fireUntil(now),
        pendingTimers: () => timers.size
    };
}
