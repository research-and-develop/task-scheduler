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

describe('FakeClock.jump: a frozen process', () => {
    it('fires nothing on the way, then every overdue timer late, in order, at the new time', async () => {
        const clock = createFakeClock(0);
        const fired: [string, number][] = [];
        const tick = () => {
            fired.push(['tick', clock.now()]);
            clock.setTimer(clock.now() + 10_000, tick);
        };
        clock.setTimer(10_000, tick);
        clock.setTimer(5_000, () => fired.push(['task', clock.now()]));
        await clock.jump('45s');
        // The repeating tick fires once (late), not at 10, 20, 30 and 40 s.
        expect(fired).toEqual([
            ['task', 45_000],
            ['tick', 45_000]
        ]);
        await clock.advance('10s');
        expect(fired.at(-1)).toEqual(['tick', 55_000]);
    });

    it('fires more than a thousand overdue timers without taking them for a loop, but still catches one', async () => {
        const clock = createFakeClock(0);
        let count = 0;
        for (let i = 1; i <= 1500; i++) clock.setTimer(i, () => count++);
        await clock.jump('1h');
        expect(count).toBe(1500);
        const loop = () => void clock.setTimer(clock.now(), loop);
        clock.setTimer(clock.now() + 1, loop);
        await expect(clock.jump('1s')).rejects.toThrow(/rescheduling itself in a loop/);
    });
});

describe('FakeClock.setTime: a wall-clock step', () => {
    it('set back: a wall-clock timer waits for its time on the new clock, an elapsed timer only for its delay', async () => {
        const clock = createFakeClock(3_600_000);
        const fired: string[] = [];
        clock.setTimer(3_610_000, () => fired.push('wall'));
        clock.setTimer(3_610_000, () => fired.push('elapsed'), { elapsed: true });
        clock.setTime(0);
        expect(clock.now()).toBe(0);
        await clock.advance('10s');
        expect(fired).toEqual(['elapsed']);
        await clock.advanceTo(3_610_000);
        expect(fired).toEqual(['elapsed', 'wall']);
    });

    it('set forward: a wall-clock timer still waits its delay, as systemClock does', async () => {
        const clock = createFakeClock(0);
        const fired: number[] = [];
        clock.setTimer(10_000, () => fired.push(clock.now()));
        clock.setTime(3_600_000);
        await clock.flush();
        expect(fired).toEqual([]);
        await clock.advance('10s');
        expect(fired).toEqual([3_610_000]);
    });

    it('fires nothing and moves no time by itself', async () => {
        const clock = createFakeClock(0);
        let fired = false;
        clock.setTimer(1000, () => (fired = true), { elapsed: true });
        clock.setTime(1_000_000);
        await clock.flush();
        expect(fired).toBe(false);
        await clock.advance(1000);
        expect(fired).toBe(true);
    });
});
