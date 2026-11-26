import { invariant } from '../util/invariant.ts';

/** A source of random numbers in [0, 1), like `Math.random`. Injected so tests can pin randomness. */
export type Random = () => number;

export const mathRandom: Random = () => Math.random();

/** A random integer in [min, max], both ends inclusive. */
export function randomInt(random: Random, min: number, max: number): number {
    invariant(Number.isInteger(min) && Number.isInteger(max), 'randomInt bounds must be integers');
    invariant(min <= max, `randomInt min (${min}) must not exceed max (${max})`);
    const r = random();
    invariant(r >= 0 && r < 1, `Random must return a number in [0, 1), got ${r}`);
    return min + Math.floor(r * (max - min + 1));
}
