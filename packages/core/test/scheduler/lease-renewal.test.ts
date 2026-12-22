/** Keeping the lease through sleeps, clock steps and a store that fails or hangs (`scheduler/lease-renewal.ts`). */
import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import type { LeaseRequest, StateStore } from '../../src/store/store.ts';
import type { ActionContext } from '../../src/task/types.ts';
import { createMemoryStateStore } from '../../src/testing.ts';
import { startPersistent } from '../helpers/persistence.ts';

const SECOND = 1000;
const HOUR = 3_600_000;
const hourly = { name: 'x', schedule: { every: '1h' }, action: () => 1 } as const;
const never = () => new Promise<void>(() => {});

/** A memory state store whose renewals can be made to fail or hang; `renewals` are the ones that worked. */
function unreliableStore() {
    const inner = createMemoryStateStore();
    const renewals: number[] = [];
    let tries = 0;
    let respond: (work: () => void) => void | Promise<void> = work => work();
    const store: StateStore = {
        ...inner,
        renew(request: LeaseRequest) {
            tries++;
            return respond(() => {
                void inner.renew(request);
                renewals.push(request.now);
            });
        }
    };
    return {
        store,
        renewals,
        tries: () => tries,
        /** How `renew` answers from now on. `work` does the renewal. */
        renewWith: (how: typeof respond) => void (respond = how),
        takeOver: (now: number) => inner.claim({ owner: 'other', now, expiresAfterMs: 30 * SECOND })
    };
}
const fail = () => {
    throw new Error('disk gone');
};

/** Seconds of elapsed time until the scheduler fenced itself, up to `limit`. */
async function secondsUntilFenced(run: Awaited<ReturnType<typeof startPersistent>>, limit = 60) {
    for (let seconds = 0; seconds <= limit; seconds++) {
        if (run.scheduler.state !== 'running') return seconds;
        await run.clock.advance(SECOND);
    }
    return Infinity;
}

describe('lease renewal: sleeps and stalls', () => {
    it.each(['45s', '5m', '3h'])('keeps running after a sleep of %s when nobody took over, without cancelling a run in progress', async slept => {
        const { store, renewals } = unreliableStore();
        let finish!: () => void;
        const long = { name: 'long', schedule: { every: '1d' }, action: () => new Promise<void>(resolve => (finish = resolve)) } as const;
        const run = await startPersistent({ store }, [long]);
        const record = run.scheduler.trigger('long');
        await run.clock.jump(slept);
        expect(renewals).toEqual([run.clock.now()]);
        finish();
        expect(await record).toMatchObject({ outcome: 'success' });
        await run.clock.advance('1m');
        expect(run.scheduler.state).toBe('running');
        expect(run.errors).toEqual([]);
        await run.scheduler.stop();
    });

    it('survives one failed renewal after a sleep, and fences when the second fails too', async () => {
        for (const failures of [1, 2]) {
            const { store, renewWith } = unreliableStore();
            const run = await startPersistent({ store }, [hourly]);
            let left = failures;
            renewWith(work => (left-- > 0 ? fail() : work()));
            await run.clock.jump('45s');
            expect(run.scheduler.state).toBe('running');
            await run.clock.advance(SECOND);
            expect(run.scheduler.state).toBe(failures === 1 ? 'running' : 'stopped');
            await run.scheduler.stop();
        }
    });

    it('keeps running when it slept in the middle of a renewal and the answer arrives after waking', async () => {
        const { store, renewWith } = unreliableStore();
        const run = await startPersistent({ store }, [hourly]);
        let answer!: () => void;
        renewWith(work => new Promise<void>(resolve => (answer = () => resolve(work()))));
        await run.clock.advance('10s');
        await run.clock.jump('5m');
        expect(run.scheduler.state).toBe('running');
        renewWith(work => work());
        answer();
        await run.clock.advance('1m');
        expect(run.scheduler.state).toBe('running');
        expect(run.errors).toEqual([]);
        await run.scheduler.stop();
    });

    it('fences when it slept in the middle of a renewal that never ends', async () => {
        const { store, renewWith } = unreliableStore();
        const run = await startPersistent({ store }, [hourly]);
        renewWith(never);
        await run.clock.advance('10s');
        await run.clock.jump('5m');
        expect(await secondsUntilFenced(run)).toBeLessThanOrEqual(10);
    });
});

describe('lease renewal: a store that hangs or is slow', () => {
    it('fences before the lease expires, whether renewals hang from the start or after one failed', async () => {
        const hangs = unreliableStore();
        const first = await startPersistent({ store: hangs.store }, [hourly]);
        hangs.renewWith(never);
        expect(await secondsUntilFenced(first)).toBe(20);
        expect(hangs.tries()).toBe(1); // one renewal at a time
        expect(first.errors).toEqual([
            expect.objectContaining({ code: ErrorCode.STORE_LOCKED, cause: expect.objectContaining({ message: 'no lease renewal succeeded for 20s' }) })
        ]);

        const later = unreliableStore();
        const second = await startPersistent({ store: later.store }, [hourly]);
        later.renewWith(fail);
        await second.clock.advance('10s');
        later.renewWith(never);
        expect(10 + (await secondsUntilFenced(second))).toBe(25);
    });

    it.each([['back', -HOUR], ['back a little, so the lease looks fresh', -12 * SECOND], ['forward', HOUR]])('fences in time also when the clock is set %s', async (_way, step) => {
        const { store, renewWith } = unreliableStore();
        const run = await startPersistent({ store }, [{ ...hourly, schedule: { every: '1d' } }]);
        renewWith(never);
        await run.clock.advance('5s');
        run.clock.setTime(run.clock.now() + step);
        expect(5 + (await secondsUntilFenced(run))).toBeLessThanOrEqual(25);
    });

    it('accepts answers that miss the deadline but arrive before the lease is stale', async () => {
        const { store, renewWith, renewals } = unreliableStore();
        const run = await startPersistent({ store }, [hourly]);
        renewWith(work => new Promise(resolve => void run.clock.setTimer(run.clock.now() + 7 * SECOND, () => resolve(work()))));
        await run.clock.advance('2m');
        expect(run.scheduler.state).toBe('running');
        expect(renewals.length).toBeGreaterThan(5);
        renewWith(work => work());
        await run.scheduler.stop();
        expect(run.errors).toEqual([]);
    });

    it('counts from when the claim was asked for, not from when the answer came', async () => {
        const { store, renewWith, renewals } = unreliableStore();
        const { clock } = await startPersistent({ store: createMemoryStateStore() }, []);
        const slow = async (request: LeaseRequest) => {
            await new Promise<void>(resolve => void clock.setTimer(clock.now() + 8 * SECOND, resolve));
            return store.claim(request);
        };
        const asked = clock.now();
        const starting = startPersistent({ store: { ...store, claim: slow }, clock }, [hourly]);
        await clock.advance('8s');
        const run = await starting;
        await clock.advance('2s');
        expect(renewals).toEqual([asked + 10 * SECOND]);
        renewWith(work => work());
        await run.scheduler.stop();
    });
});

describe('lease renewal: clock steps', () => {
    it.each([['back', -HOUR], ['forward', HOUR]])('renews within 10 s after the clock was set %s, and keeps running', async (_way, step) => {
        const { store, renewals } = unreliableStore();
        const run = await startPersistent({ store }, [{ ...hourly, schedule: { every: '1d' } }]);
        await run.clock.advance('15s');
        run.clock.setTime(run.clock.now() + step);
        const before = renewals.length;
        await run.clock.advance('10s');
        expect(renewals.length).toBe(before + 1);
        expect(Math.abs(run.clock.now() - (renewals.at(-1) ?? 0))).toBeLessThanOrEqual(5 * SECOND);
        await run.clock.advance('1m');
        expect(run.scheduler.state).toBe('running');
        expect(run.errors).toEqual([]);
        await run.scheduler.stop();
    });
});

describe('lease renewal: due runs wait for a stale lease', () => {
    const everyMinute = { name: 'm', schedule: { every: '1m' }, catchUp: 'once', action: () => 1 } as const;

    it('starts nothing after a sleep in which another scheduler took over', async () => {
        const { store, takeOver } = unreliableStore();
        const run = await startPersistent({ store }, [everyMinute]);
        await run.clock.advance('30s');
        takeOver(run.clock.now() + 35 * SECOND);
        await run.clock.jump('40s'); // the run was due 10 s ago, before the overdue renewal
        expect(run.started).toEqual([]);
        expect(run.scheduler.state).toBe('stopped');
        expect(run.errors).toEqual([expect.objectContaining({ code: ErrorCode.STORE_LOCKED })]);
    });

    it('leaves the occurrence uncounted when the lease was lost, so a later start makes it up', async () => {
        const { store, takeOver } = unreliableStore();
        const first = await startPersistent({ store }, [everyMinute]);
        await first.clock.advance('30s');
        takeOver(first.clock.now() + 35 * SECOND);
        await first.clock.jump('40s');
        expect(first.scheduler.state).toBe('stopped');
        void store.release('other');
        const second = await startPersistent({ store, clock: first.clock }, [everyMinute]);
        await second.clock.flush();
        expect(second.started.map(record => record.trigger)).toEqual(['catch-up']);
        await second.scheduler.stop();
    });

    it('starts it once the lease is renewed, late, exactly once', async () => {
        const { store } = unreliableStore();
        const run = await startPersistent({ store }, [{ ...everyMinute, schedule: { cron: '* * * * *' } }]);
        await run.clock.jump('150s');
        expect(run.started).toHaveLength(1);
        await run.clock.advance('1m');
        expect(run.started).toHaveLength(2);
        await run.scheduler.stop();
    });

    /** A scheduler that just woke up with a due run (or retry) of `x` waiting for a renewal that `answer()`s. */
    async function waitingForLease(action: (ctx: ActionContext) => unknown = () => 1, retry = false) {
        const { store, renewWith } = unreliableStore();
        const task = { ...hourly, action, ...(retry ? { retry: { attempts: 2, delay: '1m' } } : {}) };
        const run = await startPersistent({ store, gracePeriod: '10s' }, [task, { ...hourly, name: 'other', schedule: { every: '1h' } }]);
        if (retry) void run.scheduler.trigger('x'); // its first attempt fails now, the retry comes a minute later
        await run.clock.flush();
        let work!: () => void;
        let resolve!: () => void;
        renewWith(renew => {
            work = renew;
            return new Promise<void>(done => (resolve = done));
        });
        const before = run.started.length;
        await run.clock.jump(retry ? '90s' : '61m');
        const answer = async () => {
            renewWith(renew => renew());
            work();
            resolve();
            await run.clock.flush();
        };
        const startedNow = () => run.started.slice(before).map(record => record.task);
        expect(startedNow()).toEqual([]);
        return { ...run, answer, startedNow };
    }

    it('runs what waited in order when the renewal of an asynchronous store succeeds', async () => {
        const run = await waitingForLease();
        expect(run.scheduler.get('x')?.nextRunAt?.getTime()).toBeLessThan(run.clock.now());
        await run.answer();
        expect(run.startedNow()).toEqual(['x', 'other']);
        await run.scheduler.stop();
    });

    it.each([
        ['paused', run => run.scheduler.pause('x')],
        ['removed', run => run.scheduler.remove('x')],
        ['given another schedule', run => run.scheduler.update('x', { schedule: { every: '2h' } })],
        ['resumed after a pause', run => void (run.scheduler.pause('x'), run.scheduler.resume('x'))]
    ] satisfies [string, (run: Awaited<ReturnType<typeof waitingForLease>>) => void][])('drops the waiting run of a task that was %s meanwhile', async (_what, change) => {
        const run = await waitingForLease();
        change(run);
        await run.answer();
        expect(run.startedNow()).toEqual(['other']);
        await run.scheduler.stop();
    });

    it('drops the waiting run of an `every` task that ran by hand meanwhile: it counts from the end of that run', async () => {
        const run = await waitingForLease();
        await run.scheduler.trigger('x');
        await run.answer();
        expect(run.startedNow()).toEqual(['x', 'other']);
        expect(run.scheduler.get('x')?.nextRunAt?.getTime()).toBe(run.clock.now() + HOUR);
        await run.scheduler.stop();
    });

    it('starts nothing once stop() was called, though the renewal succeeds during the grace period', async () => {
        const run = await waitingForLease();
        const stopped = run.scheduler.stop();
        await run.answer();
        await run.clock.advance('10s');
        await stopped;
        expect(run.startedNow()).toEqual([]);
    });

    it('holds a retry the same way, and drops it if the task was paused meanwhile', async () => {
        const boom = () => {
            throw new Error('boom');
        };
        const retried = await waitingForLease(boom, true);
        await retried.answer();
        expect(retried.startedNow()).toEqual(['x']);
        await retried.scheduler.stop();
        const paused = await waitingForLease(boom, true);
        paused.scheduler.pause('x');
        await paused.answer();
        expect(paused.startedNow()).toEqual([]);
        await paused.scheduler.stop();
    });

    it('drops everything that waited when the renewal never ends, and changes nothing about the task', async () => {
        const run = await waitingForLease();
        const before = run.scheduler.get('x');
        expect(await secondsUntilFenced(run)).toBeLessThanOrEqual(10);
        expect(run.startedNow()).toEqual([]);
        expect(run.scheduler.get('x')?.runCount).toBe(before?.runCount);
    });
});
