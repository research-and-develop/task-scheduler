import { describe, expect, it } from 'vitest';
import type { RunRecord } from '../../src/run/types.ts';
import { MemoryStore } from '../../src/store/memory-store.ts';
import { storeContract } from '../contracts/store-contract.ts';

storeContract({ describe, it }, () => new MemoryStore());

let n = 0;
const run = (task: string): RunRecord => ({
    id: `r${++n}`,
    task,
    trigger: 'schedule',
    attempt: 1,
    scheduledFor: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:00.000Z',
    durationMs: 0,
    outcome: 'success',
    exitCode: 0
});
const all = { limit: 100 };

describe('MemoryStore', () => {
    it('keeps at most historyLimit runs per task', () => {
        const store = new MemoryStore({ historyLimit: 2 });
        const [r1, r2, r3] = [run('a'), run('a'), run('a')];
        [r1!, r2!, r3!].forEach(r => store.recordRun(r));
        store.recordRun(run('b'));
        expect(store.listRuns({ tasks: ['a'], limit: 100 }).runs).toEqual([r3, r2]);
        expect(store.listRuns(all).runs).toHaveLength(3);
    });

    it('a cursor pointing at evicted runs still works: it means "older than that"', () => {
        const store = new MemoryStore({ historyLimit: 3 });
        const runs = Array.from({ length: 3 }, () => run('a'));
        runs.forEach(r => store.recordRun(r));
        const first = store.listRuns({ limit: 1 });
        Array.from({ length: 3 }, () => run('a')).forEach(r => store.recordRun(r)); // evicts the older three
        expect(store.listRuns({ limit: 10, cursor: first.next as string })).toEqual({ runs: [] });
    });

    it('can keep nothing, and rejects a bad limit', () => {
        const store = new MemoryStore({ historyLimit: 0 });
        store.recordRun(run('a'));
        expect(store.listRuns(all)).toEqual({ runs: [] });
        expect(() => new MemoryStore({ historyLimit: -1 })).toThrow(RangeError);
        expect(() => new MemoryStore({ historyLimit: 1.5 })).toThrow(RangeError);
    });
});
