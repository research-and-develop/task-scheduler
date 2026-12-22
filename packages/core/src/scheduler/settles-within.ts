import type { Clock } from '../time/clock.ts';

/** A state store that doesn't answer can't hold up `stop()` for longer than this at any one step. */
export const STORE_ANSWER_MS = 5_000;

/**
 * Whether `work` settles (either way) within `ms` of elapsed time. The timer keeps Node alive: `stop()` waits on it.
 * `work` isn't stopped, and a rejection after that is ignored.
 */
export function settlesWithin(clock: Clock, ms: number, work: Promise<unknown>): Promise<boolean> {
    return new Promise(resolve => {
        const timer = clock.setTimer(clock.now() + ms, () => resolve(false), { elapsed: true });
        const settled = () => {
            timer.cancel();
            resolve(true);
        };
        work.then(settled, settled);
    });
}

/** What a step that ran out of time failed with. */
export const noAnswer = (ms: number) => new Error(`the store didn't answer within ${ms / 1000}s`);
