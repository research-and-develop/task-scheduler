import { describe, expect, it } from 'vitest';
import { local } from '../helpers/local.ts';
import { sweep } from '../helpers/sweep.ts';

// 7h 13m 17s: an odd stride so cursors land on every hour, minute and second over time.
const STRIDE = (7 * 3600 + 13 * 60 + 17) * 1000 + 123;

describe('schedule properties over 2023-2026', () => {
    it('every search terminates, moves forward, fits the schedule and skips nothing', { timeout: 30_000 }, () => {
        const { checks } = sweep(local(2023, 1, 1), local(2026, 12, 31), STRIDE);
        expect(checks).toBeGreaterThan(40_000);
    });
});
