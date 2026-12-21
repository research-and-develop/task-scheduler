/**
 * Helpers for testing code that uses the scheduler, without real waiting.
 *
 * ```ts
 * const clock = createFakeClock(new Date('2026-01-05T08:00:00Z'));
 * const scheduler = createScheduler({ clock, random: seededRandom(1) }).add(task);
 * await scheduler.start();
 * await clock.advance('1h');   // fires every timer due in the next hour, in order
 * ```
 */
import type { Clock, Timer } from './time/clock.ts';
import { parseDuration, type DurationInput } from './time/duration.ts';
import type { Random } from './time/random.ts';

import { CRASH } from './scheduler/crash.ts';
import type { Scheduler } from './scheduler/create-scheduler.ts';

export { storeContract, type ContractRunner } from './store/contract/store-contract.ts';
export { createMemoryStateStore } from './store/memory-state-store.ts';

/**
 * Stops a scheduler the way a killed process does: every timer is cancelled and every run aborted,
 * and nothing is saved and no lease is given back. Then advance the fake clock past the lease expiry
 * (30 s) and start a second scheduler on the same store to test recovery. Resolves once the aborted
 * runs have ended.
 */
export async function simulateCrash(scheduler: Scheduler): Promise<void> {
    const crash = (scheduler as unknown as Record<symbol, unknown>)[CRASH];
    if (typeof crash !== 'function') {
        throw new TypeError('simulateCrash() takes a scheduler made by createScheduler()');
    }
    await (crash as () => Promise<void>)();
}

export interface FakeClock extends Clock {
    /** Moves time forward, firing due timers in order and letting async work settle after each. */
    advance(duration: DurationInput): Promise<void>;
    /** Moves time to `time` (never backwards), firing due timers on the way. */
    advanceTo(time: Date | number): Promise<void>;
    /** Fires timers that are already due and lets pending async work settle, without moving time. */
    flush(): Promise<void>;
    /** Number of timers waiting to fire. */
    pendingTimers(): number;
}

interface PendingTimer {
    readonly at: number;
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

export function createFakeClock(start: Date | number = 0): FakeClock {
    let now = typeof start === 'number' ? start : start.getTime();
    let seq = 0;
    const timers = new Set<PendingTimer>();

    const settle = async () => {
        for (let i = 0; i < SETTLE_TURNS; i++) {
            await new Promise<void>(resolve => setImmediate(resolve));
        }
    };

    const nextDue = (until: number): PendingTimer | undefined => {
        let due: PendingTimer | undefined;
        for (const timer of timers) {
            if (timer.at <= until && (due === undefined || timer.at < due.at || (timer.at === due.at && timer.seq < due.seq))) {
                due = timer;
            }
        }
        return due;
    };

    const advanceTo = async (time: Date | number) => {
        const target = typeof time === 'number' ? time : time.getTime();
        await settle();
        let sameInstant = 0;
        let fired = 0;
        for (let due = nextDue(target); due !== undefined; due = nextDue(target), fired++) {
            sameInstant = due.at <= now ? sameInstant + 1 : 0;
            if (sameInstant > MAX_TIMERS_AT_ONE_INSTANT || fired >= MAX_TIMERS_PER_ADVANCE) {
                throw new Error(
                    `too many timers fired without time moving forward (${sameInstant} at one instant, ${fired} in total); is something rescheduling itself in a loop?`
                );
            }
            timers.delete(due);
            now = Math.max(now, due.at);
            due.callback();
            await settle();
        }
        now = Math.max(now, target);
        await settle();
    };

    return {
        now: () => now,
        setTimer(at, callback): Timer {
            const timer: PendingTimer = { at, seq: seq++, callback };
            timers.add(timer);
            return { cancel: () => void timers.delete(timer) };
        },
        advance: duration => advanceTo(now + parseDuration(duration, 'advance')),
        advanceTo,
        flush: () => advanceTo(now),
        pendingTimers: () => timers.size
    };
}

/** A deterministic Random (mulberry32): the same seed always gives the same sequence. */
export function seededRandom(seed: number): Random {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
