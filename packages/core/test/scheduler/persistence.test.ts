import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { createScheduler } from '../../src/scheduler/create-scheduler.ts';
import { createMemoryStateStore, createFakeClock } from '../../src/testing.ts';
import type { TaskDefinition } from '../../src/task/types.ts';
import { local } from '../helpers/local.ts';
import { makePersistent, mirroredStore } from '../helpers/persistence.ts';

const MINUTE = 60_000;
const failing = (name: string, extra: Partial<TaskDefinition> = {}): TaskDefinition =>
    ({ name, schedule: { every: '1m' }, action: () => new Error('boom'), ...extra }) as TaskDefinition;

describe('persistence: what survives a restart', () => {
    it('keeps run counts, failure streaks, last runs and pauses', async () => {
        const { store } = mirroredStore();
        const first = makePersistent({ store });
        first.scheduler
            .add({ name: 'ok', schedule: { every: '1m' }, action: () => 1 })
            .add(failing('bad', { pauseAfterFailures: 2 }))
            .add({ name: 'held', schedule: { every: '1m' }, action: () => 1 });
        await first.scheduler.start();
        first.scheduler.pause('held');
        await first.clock.advance(2 * MINUTE);
        await first.scheduler.stop();
        expect(first.scheduler.get('bad')?.pause?.reason).toBe('failures');

        const second = makePersistent({ store, clock: first.clock });
        second.scheduler
            .add({ name: 'ok', schedule: { every: '1m' }, action: () => 1 })
            .add(failing('bad', { pauseAfterFailures: 2 }))
            .add({ name: 'held', schedule: { every: '1m' }, action: () => 1 });
        await second.scheduler.start();
        const ok = second.scheduler.get('ok');
        expect(ok?.runCount).toBe(2);
        expect(ok?.lastSuccess?.id).toBe(first.scheduler.get('ok')?.lastSuccess?.id);
        expect(second.scheduler.get('bad')).toMatchObject({ status: 'paused', consecutiveFailures: 2, runCount: 2 });
        expect(second.scheduler.get('held')?.pause?.reason).toBe('user');
        expect(second.messages('warn')).toEqual([
            expect.stringMatching(/^bad: has been paused since .* \(failures\); call scheduler\.resume\("bad"\)/),
            expect.stringMatching(/^held: has been paused since .* \(user\)/)
        ]);
        await second.clock.advance(5 * MINUTE);
        expect(second.scheduler.get('held')?.runCount).toBe(0);
        await second.scheduler.stop();
    });

    it('keeps counting toward times across restarts', async () => {
        const { store } = mirroredStore();
        const task = { name: 'thrice', schedule: { every: '1m', times: 3 }, action: () => 1 } as const;
        const first = makePersistent({ store });
        await first.scheduler.add(task).start();
        await first.clock.advance(2 * MINUTE);
        await first.scheduler.stop();

        const second = makePersistent({ store, clock: first.clock });
        await second.scheduler.add(task).start();
        await second.clock.advance(10 * MINUTE);
        expect(second.scheduler.get('thrice')).toMatchObject({ runCount: 3, status: 'done' });
        await second.scheduler.stop();
    });

    it('starts the schedule counts over when the code changed the trigger, and keeps the rest', async () => {
        const { store } = mirroredStore();
        const first = makePersistent({ store });
        await first.scheduler.add({ name: 'x', schedule: { every: '1m', times: 2 }, action: () => 1 }).start();
        await first.clock.advance(2 * MINUTE);
        await first.scheduler.stop();

        const second = makePersistent({ store, clock: first.clock });
        await second.scheduler.add({ name: 'x', schedule: { every: '5m', times: 2 }, action: () => 1 }).start();
        expect(second.messages()).toContain("x: the task's trigger changed since its state was saved; its schedule counts start over");
        await second.clock.advance(20 * MINUTE);
        expect(second.scheduler.get('x')).toMatchObject({ runCount: 4, status: 'done' });
        await second.scheduler.stop();
    });

    it('restores a task added after start, and keeps entries of tasks not added', async () => {
        const { store } = mirroredStore();
        const first = makePersistent({ store });
        await first.scheduler.add(failing('a')).add(failing('b')).start();
        await first.clock.advance(MINUTE);
        await first.scheduler.stop();

        const second = makePersistent({ store, clock: first.clock });
        await second.scheduler.add({ name: 'new', schedule: { every: '1h' }, action: () => 1 }).start();
        expect(second.messages('info')).toContain("kept stored state of tasks that aren't added: a, b");
        second.scheduler.add(failing('a'));
        expect(second.scheduler.get('a')?.consecutiveFailures).toBe(1);
        await second.scheduler.stop();

        const third = makePersistent({ store, clock: first.clock });
        await third.scheduler.add(failing('b')).start();
        expect(third.scheduler.get('b')?.runCount).toBe(1);
        await third.scheduler.stop();
    });

    it('deletes the stored entry of a removed task; added again, it starts fresh', async () => {
        const { store, saved } = mirroredStore();
        const first = makePersistent({ store });
        await first.scheduler.add(failing('x')).start();
        await first.clock.advance(MINUTE);
        expect(saved.has('x')).toBe(true);
        first.scheduler.remove('x');
        await first.clock.flush();
        expect(saved.has('x')).toBe(false);
        first.scheduler.add(failing('x'));
        expect(first.scheduler.get('x')?.runCount).toBe(0);
        await first.scheduler.stop();
    });

    it('clamps stored times later than now, with a warning', async () => {
        const { store } = mirroredStore();
        const clock = createFakeClock(local(2023, 11, 20, 10));
        const first = makePersistent({ store, clock });
        await first.scheduler.add({ name: 'x', schedule: { hours: '*' }, action: () => 1 }).start();
        first.scheduler.pause('x');
        await clock.advance(3 * 60 * MINUTE);
        await first.scheduler.stop();

        // The next start runs on a machine whose clock is a day behind.
        const second = makePersistent({ store, clock: createFakeClock(local(2023, 11, 19, 10)) });
        await second.scheduler.add({ name: 'x', schedule: { hours: '*' }, action: () => 1 }).start();
        expect(second.messages('warn')).toContainEqual(expect.stringMatching(/^x: stored times are later than now \(coveredUntil, paused\.at\)/));
        expect(second.scheduler.get('x')?.pause?.at.getTime()).toBe(local(2023, 11, 19, 10));
        await second.scheduler.stop();
    });
});

describe('persistence: entries that cannot be used', () => {
    const seeded = (state: unknown) => {
        const store = createMemoryStateStore();
        const owner = { owner: 'seed', now: 0, expiresAfterMs: 1 };
        store.claim(owner);
        store.saveTasks(owner, [{ name: 'x', state }], []);
        store.release('seed');
        return mirroredStore(store);
    };

    it('starts a task with an unreadable entry fresh, reports STORE_INVALID and replaces the entry', async () => {
        const { store, saved } = seeded({ v: 1, trigger: 1 });
        const run = makePersistent({ store });
        await run.scheduler.add(failing('x')).start();
        expect(run.errors).toEqual([expect.objectContaining({ code: ErrorCode.STORE_INVALID, task: 'x' })]);
        expect(run.errors[0]?.message).toContain("can't be read");
        await run.clock.flush();
        expect(saved.get('x')).toMatchObject({ v: 1, runCount: 0 });
        await run.scheduler.stop();
    });

    it('never overwrites an entry written by a newer version', async () => {
        const { store, saved, saves } = seeded({ v: 2, future: true });
        const run = makePersistent({ store });
        await run.scheduler.add(failing('x')).start();
        expect(run.errors).toEqual([expect.objectContaining({ code: ErrorCode.STORE_INVALID, task: 'x' })]);
        await run.clock.advance(3 * MINUTE);
        await run.scheduler.stop();
        expect(saved.has('x')).toBe(false);
        expect(saves()).toBe(0);
    });
});

describe('persistence: options and the start report', () => {
    it('rejects a store with only some of the state methods', () => {
        const store = { ...createMemoryStateStore(), release: undefined };
        expect(() => createScheduler({ store })).toThrow(new TypeError(
            'a store keeps task state only with all of claim, renew, saveTasks and release; this one has only claim, renew, saveTasks'
        ));
    });

    it('logs a first start, then what was restored and when it was saved', async () => {
        const { store } = mirroredStore();
        const first = makePersistent({ store });
        await first.scheduler.add(failing('x')).start();
        expect(first.messages('info')[0]).toBe('started with 1 task(s); first start with the in-memory state store, nothing restored');
        await first.clock.advance(MINUTE);
        await first.scheduler.stop();
        await first.clock.advance(90 * MINUTE);

        const second = makePersistent({ store, clock: first.clock });
        await second.scheduler.add(failing('x')).start();
        expect(second.messages('info')[0]).toMatch(
            /^started with 1 task\(s\); restored 1 from the in-memory state store \(last saved 2023-11-20T\d\d:01:00\.000Z, 90m ago\)$/
        );
        await second.scheduler.stop();
    });

    it('says that an update() lasts until restart', async () => {
        const run = makePersistent({ store: createMemoryStateStore() });
        await run.scheduler.add(failing('x')).start();
        run.scheduler.update('x', { schedule: { every: '5m' } });
        expect(run.messages('info')).toContain('x: updated; new trigger; the change lasts until restart');
        await run.scheduler.stop();
    });
});
