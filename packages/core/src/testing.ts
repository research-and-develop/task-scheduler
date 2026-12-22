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
import type { Random } from './time/random.ts';

import { CRASH } from './scheduler/crash.ts';
import type { Scheduler } from './scheduler/create-scheduler.ts';

export { createFakeClock, type FakeClock } from './time/fake-clock.ts';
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
