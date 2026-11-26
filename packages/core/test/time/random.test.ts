import { describe, expect, it } from 'vitest';
import { randomInt } from '../../src/time/random.ts';
import { seededRandom } from '../../src/testing.ts';

describe('randomInt', () => {
    it('covers both ends of the range', () => {
        expect(randomInt(() => 0, 1, 10)).toBe(1);
        expect(randomInt(() => 0.999999, 1, 10)).toBe(10);
        expect(randomInt(() => 0.5, 7, 7)).toBe(7);
    });

    it('stays within [min, max] for many draws', () => {
        const random = seededRandom(42);
        for (let i = 0; i < 1000; i++) {
            const value = randomInt(random, -3, 3);
            expect(value).toBeGreaterThanOrEqual(-3);
            expect(value).toBeLessThanOrEqual(3);
            expect(Number.isInteger(value)).toBe(true);
        }
    });

    it('rejects a broken random source and bad bounds', () => {
        expect(() => randomInt(() => 1, 0, 5)).toThrow(/\[0, 1\)/);
        expect(() => randomInt(() => 0, 5, 1)).toThrow(/must not exceed/);
        expect(() => randomInt(() => 0, 0.5, 1)).toThrow(/integers/);
    });
});

describe('seededRandom', () => {
    it('is deterministic per seed and within [0, 1)', () => {
        const a = seededRandom(7);
        const b = seededRandom(7);
        const c = seededRandom(8);
        const seqA = Array.from({ length: 5 }, a);
        expect(Array.from({ length: 5 }, b)).toEqual(seqA);
        expect(Array.from({ length: 5 }, c)).not.toEqual(seqA);
        for (const value of seqA) {
            expect(value).toBeGreaterThanOrEqual(0);
            expect(value).toBeLessThan(1);
        }
    });
});
