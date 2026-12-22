/** The state part of the store contract: leases and saving tasks (only for state stores). */
import assert from 'node:assert/strict';
import { ErrorCode } from '../../errors.ts';
import type { RunRecord } from '../../run/types.ts';
import { STATE_METHODS, type LeaseRequest, type StateStore, type Store } from '../store.ts';
import type { ContractRunner } from './store-contract.ts';

const EXPIRES = 30_000;
const T0 = Date.UTC(2026, 0, 1);
const as = (owner: string, now = T0): LeaseRequest => ({ owner, now, expiresAfterMs: EXPIRES });
const isLocked = (error: unknown) => (error as { code?: string }).code === ErrorCode.STORE_LOCKED;
const names = (tasks: readonly { name: string }[]) => tasks.map(task => task.name).sort();

export function stateContract({ describe, it }: ContractRunner, createStore: () => Store | Promise<Store>): void {
    /** The store under test, or undefined for a history-only store (the state rules don't apply). */
    const stateStore = async (): Promise<StateStore | undefined> => {
        const store = await createStore();
        const present = STATE_METHODS.filter(method => typeof store[method] === 'function');
        return present.length === 0 ? undefined : (store as StateStore);
    };

    describe('store contract: state', () => {
        it('has all four state methods (claim, renew, saveTasks, release) or none', async () => {
            const store = await createStore();
            const present = STATE_METHODS.filter(method => typeof store[method] === 'function');
            assert.ok(present.length === 0 || present.length === STATE_METHODS.length, `only ${present.join(', ')}`);
        });

        it('saves tasks and returns them, as JSON, at the next claim', async () => {
            const store = await stateStore();
            if (store === undefined) return;
            assert.deepEqual((await store.claim(as('a'))).tasks, []);
            const state = { v: 1, count: 2, nested: { list: [1, 'two', null] } };
            await store.saveTasks(as('a', T0 + 1000), [{ name: 'x', state }, { name: 'y', state: 1 }], []);
            await store.release('a');
            const claim = await store.claim(as('b', T0 + 2000));
            assert.deepEqual(names(claim.tasks), ['x', 'y']);
            assert.deepEqual(claim.tasks.find(task => task.name === 'x')?.state, state);
            assert.equal(claim.lastSavedAt, T0 + 1000);
        });

        it('deletes removed tasks, and keeps a name that is both put and removed', async () => {
            const store = await stateStore();
            if (store === undefined) return;
            await store.claim(as('a'));
            await store.saveTasks(as('a'), [{ name: 'x', state: 1 }, { name: 'y', state: 1 }, { name: 'z', state: 1 }], []);
            await store.saveTasks(as('a'), [{ name: 'y', state: 2 }], ['x', 'y', 'missing']);
            await store.release('a');
            const { tasks } = await store.claim(as('a'));
            assert.deepEqual(names(tasks), ['y', 'z']);
            assert.equal(tasks.find(task => task.name === 'y')?.state, 2);
        });

        it("refuses a live lease to another owner with STORE_LOCKED, and gives the holder its own again", async () => {
            const store = await stateStore();
            if (store === undefined) return;
            await store.claim(as('a'));
            await assert.rejects(async () => store.claim(as('b', T0 + EXPIRES - 1)), isLocked);
            await store.claim(as('a', T0 + 1000));
        });

        it('lets another owner take an expired lease, or one renewed in the far future (a clock set back)', async () => {
            const store = await stateStore();
            if (store === undefined) return;
            await store.claim(as('a'));
            await store.claim(as('b', T0 + EXPIRES));
            await store.claim(as('c', T0 + EXPIRES - 2 * EXPIRES - 1));
        });

        it("keeps a lease live for as long as its holder asked, even if the request's expiry is shorter", async () => {
            const store = await stateStore();
            if (store === undefined) return;
            const long = (owner: string, now: number) => ({ owner, now, expiresAfterMs: 2 * EXPIRES });
            await store.claim(long('a', T0 - EXPIRES));
            await store.renew(long('a', T0));
            await assert.rejects(async () => store.claim(as('b', T0 + 2 * EXPIRES - 1)), isLocked);
            await assert.rejects(async () => store.claim(as('b', T0 - 2 * EXPIRES)), isLocked, 'renewed ahead of a slow clock');
            await store.claim(as('b', T0 + 2 * EXPIRES));
        });

        it('lets the holder renew and save after its lease expired, while nobody took it', async () => {
            const store = await stateStore();
            if (store === undefined) return;
            await store.claim(as('a'));
            await store.renew(as('a', T0 + 5 * EXPIRES));
            await store.saveTasks(as('a', T0 + 6 * EXPIRES), [{ name: 'x', state: 1 }], []);
        });

        it('refuses renew and saveTasks with STORE_LOCKED once another owner took over, and keeps its tasks', async () => {
            const store = await stateStore();
            if (store === undefined) return;
            await store.claim(as('a'));
            await store.claim(as('b', T0 + EXPIRES));
            await store.saveTasks(as('b', T0 + EXPIRES), [{ name: 'x', state: 'b' }], []);
            await assert.rejects(async () => store.renew(as('a', T0 + EXPIRES + 1)), isLocked);
            await assert.rejects(async () => store.saveTasks(as('a', T0 + EXPIRES + 1), [{ name: 'x', state: 'a' }], []), isLocked);
            await store.release('b');
            const { tasks } = await store.claim(as('c', T0 + EXPIRES + 2));
            assert.equal(tasks.find(task => task.name === 'x')?.state, 'b');
        });

        it('records runs while the lease is held; after a release it may refuse them, but only with STORE_LOCKED', async () => {
            const store = await stateStore();
            if (store === undefined) return;
            const at = new Date(T0).toISOString();
            const run = (id: string): RunRecord => ({ id, task: 'x', trigger: 'manual', attempt: 1, scheduledFor: at, startedAt: at, outcome: 'success' });
            await store.claim(as('a'));
            await store.recordRun(run('held'));
            await store.release('a');
            let refused = false;
            try {
                await store.recordRun(run('late'));
            } catch (error) {
                assert.ok(isLocked(error), `refused with ${String(error)}`);
                refused = true;
            }
            await store.claim(as('b', T0 + 1));
            await store.recordRun(run('again'));
            const { runs } = await store.listRuns({ limit: 10 });
            assert.deepEqual(runs.map(({ id }) => id), refused ? ['again', 'held'] : ['again', 'late', 'held']);
        });

        it('can be claimed at once after release; a release by another owner does nothing', async () => {
            const store = await stateStore();
            if (store === undefined) return;
            await store.claim(as('a'));
            await store.release('b');
            await assert.rejects(async () => store.claim(as('b', T0 + 1)), isLocked);
            await store.release('a');
            await store.claim(as('b', T0 + 2));
            await assert.rejects(async () => store.saveTasks(as('a', T0 + 3), [], ['x']), isLocked);
        });
    });
}
