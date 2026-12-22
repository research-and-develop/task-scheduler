import { expect, it } from 'vitest';
import { sleepSync } from '../../src/time/sleep-sync.ts';

it('sleepSync blocks for about the time given', () => {
    const before = performance.now();
    sleepSync(20);
    expect(performance.now() - before).toBeGreaterThan(15);
});
