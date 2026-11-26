import { describe, expect, it } from 'vitest';
import { createFakeClock } from '../../src/testing.ts';

describe('createFakeClock', () => {
    it('fires due timers in time order, then insertion order', async () => {
        const clock = createFakeClock(1000);
        const fired: string[] = [];
        clock.setTimer(3000, () => fired.push('c'));
        clock.setTimer(2000, () => fired.push('a'));
        clock.setTimer(2000, () => fired.push('b'));
        clock.setTimer(9000, () => fired.push('late'));
        await clock.advance(2000);
        expect(fired).toEqual(['a', 'b', 'c']);
        expect(clock.now()).toBe(3000);
        expect(clock.pendingTimers()).toBe(1);
    });

    it('sets now to each timer time while it fires', async () => {
        const clock = createFakeClock(0);
        const seen: number[] = [];
        clock.setTimer(500, () => seen.push(clock.now()));
        await clock.advance('1s');
        expect(seen).toEqual([500]);
        expect(clock.now()).toBe(1000);
    });

    it('fires timers created while advancing if they fall inside the window', async () => {
        const clock = createFakeClock(0);
        const fired: number[] = [];
        const tick = () => {
            fired.push(clock.now());
            clock.setTimer(clock.now() + 100, tick);
        };
        clock.setTimer(100, tick);
        await clock.advance(350);
        expect(fired).toEqual([100, 200, 300]);
    });

    it('lets async work settle between timers', async () => {
        const clock = createFakeClock(0);
        const order: string[] = [];
        clock.setTimer(10, () => {
            void (async () => {
                await Promise.resolve();
                await new Promise(resolve => setImmediate(resolve));
                order.push('async done');
            })();
        });
        clock.setTimer(20, () => order.push('second timer'));
        await clock.advance(20);
        expect(order).toEqual(['async done', 'second timer']);
    });

    it('cancels timers and never moves backwards', async () => {
        const clock = createFakeClock(new Date(5000));
        let fired = false;
        clock.setTimer(6000, () => (fired = true)).cancel();
        await clock.advanceTo(4000);
        expect(clock.now()).toBe(5000);
        await clock.advanceTo(7000);
        expect(fired).toBe(false);
    });

    it('fails loudly instead of hanging on a zero-delay loop', async () => {
        const clock = createFakeClock(0);
        const loop = () => void clock.setTimer(clock.now(), loop);
        clock.setTimer(0, loop);
        await expect(clock.advance(1)).rejects.toThrow(/rescheduling itself in a loop/);
    });
});
