/**
 * The behaviour every `Store` must have, as a plain function so any test runner can run it:
 * `storeContract({ describe, it }, () => new MyStore())`. It asserts with `node:assert/strict` and
 * imports nothing else, so it stays free of test-framework dependencies. Exported from `/testing`
 * for third-party stores.
 */
import assert from 'node:assert/strict';
import { ErrorCode } from '../../errors.ts';
import type { StoreQuery } from '../../run/query.ts';
import type { RunOutcome, RunRecord, RunTrigger } from '../../run/types.ts';
import type { Store, StorePage } from '../store.ts';

/** The two functions of a test runner the contract uses. Vitest, Jest and `node:test` all fit. */
export interface ContractRunner {
    describe(name: string, body: () => void): void;
    it(name: string, body: () => Promise<void> | void): void;
}

/** Makes run records; `startedAt` counts up one minute per run unless given. */
function runFactory() {
    let n = 0;
    return (task: string, options: { outcome?: RunOutcome; trigger?: RunTrigger; startedAt?: number } = {}): RunRecord => {
        n++;
        const started = new Date(options.startedAt ?? Date.UTC(2026, 0, 1, 0, n)).toISOString();
        const outcome = options.outcome ?? 'success';
        return {
            id: `r${n}`,
            task,
            trigger: options.trigger ?? 'schedule',
            attempt: 1,
            scheduledFor: started,
            startedAt: started,
            finishedAt: started,
            durationMs: 0,
            outcome,
            exitCode: outcome === 'success' ? 0 : 1
        };
    };
}

/**
 * Registers the store contract's tests with `runner`. `createStore` makes a new, empty store for each
 * test. Assertions check error `.code`, never `instanceof`, so a store built against another copy of
 * core still passes.
 */
export function storeContract({ describe, it }: ContractRunner, createStore: () => Store | Promise<Store>): void {
    const setup = async (records: readonly RunRecord[]) => {
        const store = await createStore();
        for (const record of records) await store.recordRun(record);
        const list = async (query: Partial<StoreQuery> = {}): Promise<StorePage> => store.listRuns({ limit: 100, ...query });
        const ids = async (query: Partial<StoreQuery> = {}) => (await list(query)).runs.map(record => record.id);
        return { store, list, ids };
    };

    describe('store contract', () => {
        it('lists newest recorded first, even when start times tie or run backwards', async () => {
            const run = runFactory();
            const same = Date.UTC(2026, 0, 1);
            const records = [run('a', { startedAt: same }), run('b', { startedAt: same }), run('a', { startedAt: same - 60_000 })];
            const { ids } = await setup(records);
            assert.deepEqual(await ids(), ['r3', 'r2', 'r1']);
        });

        it('filters by tasks, outcome, trigger, since (inclusive) and before (exclusive)', async () => {
            const run = runFactory();
            const records = [
                run('a'),
                run('a', { outcome: 'failure' }),
                run('b', { trigger: 'manual' }),
                run('c', { outcome: 'timeout', trigger: 'manual' })
            ];
            const { ids } = await setup(records);
            assert.deepEqual(await ids({ tasks: ['a'] }), ['r2', 'r1']);
            assert.deepEqual(await ids({ tasks: ['a', 'c'] }), ['r4', 'r2', 'r1']);
            assert.deepEqual(await ids({ tasks: [] }), [], 'an empty list matches nothing');
            assert.deepEqual(await ids({ tasks: ['missing'] }), []);
            assert.deepEqual(await ids({ outcome: 'failure' }), ['r2']);
            assert.deepEqual(await ids({ trigger: 'manual' }), ['r4', 'r3']);
            assert.deepEqual(await ids({ trigger: 'manual', outcome: 'timeout' }), ['r4']);
            const second = Date.UTC(2026, 0, 1, 0, 2);
            const fourth = Date.UTC(2026, 0, 1, 0, 4);
            assert.deepEqual(await ids({ since: second }), ['r4', 'r3', 'r2']);
            assert.deepEqual(await ids({ before: second }), ['r1']);
            assert.deepEqual(await ids({ since: second, before: fourth }), ['r3', 'r2']);
        });

        it('returns at most limit runs, with next only when older matching runs exist', async () => {
            const run = runFactory();
            const { list } = await setup([run('a'), run('a'), run('a')]);
            const exact = await list({ limit: 3 });
            assert.equal(exact.runs.length, 3);
            assert.equal(exact.next, undefined, 'no next when the page holds the last match');
            const short = await list({ limit: 2 });
            assert.deepEqual(short.runs.map(record => record.id), ['r3', 'r2']);
            assert.equal(typeof short.next, 'string');
            assert.equal((await list({ tasks: ['missing'] })).next, undefined);
        });

        it('walking every page returns each matching run exactly once, in order; the last page has no next', async () => {
            const run = runFactory();
            const records = Array.from({ length: 11 }, (_, i) => run(i % 3 === 0 ? 'b' : 'a'));
            const { list } = await setup(records);
            for (const query of [{}, { tasks: ['a'] }] as Partial<StoreQuery>[]) {
                const seen: string[] = [];
                let cursor: string | undefined;
                for (let pages = 0; pages < 20; pages++) {
                    const page = await list({ ...query, limit: 3, ...(cursor === undefined ? {} : { cursor }) });
                    seen.push(...page.runs.map(record => record.id));
                    cursor = page.next;
                    if (cursor === undefined) break;
                    assert.equal(page.runs.length, 3, 'only the last page may be short');
                }
                assert.equal(cursor, undefined, 'paging ended');
                const expected = records.filter(record => query.tasks === undefined || query.tasks.includes(record.task));
                assert.deepEqual(seen, expected.map(record => record.id).reverse());
            }
        });

        it('runs recorded while paging do not shift older pages', async () => {
            const run = runFactory();
            const { store, list } = await setup([run('a'), run('a'), run('a'), run('a')]);
            const first = await list({ limit: 2 });
            await store.recordRun(run('a'));
            await store.recordRun(run('a'));
            const second = await list({ limit: 2, cursor: first.next as string });
            assert.deepEqual(second.runs.map(record => record.id), ['r2', 'r1']);
            assert.equal(second.next, undefined);
        });

        it('rejects a cursor it did not make with INVALID_ARGUMENT', async () => {
            const { list } = await setup([]);
            await assert.rejects(
                async () => list({ cursor: 'not-a-cursor' }),
                (error: unknown) => (error as { code?: string }).code === ErrorCode.INVALID_ARGUMENT
            );
        });
    });
}
