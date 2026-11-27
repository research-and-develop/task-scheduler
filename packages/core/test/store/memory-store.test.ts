import { describe, expect, it } from 'vitest';
import type { RunRecord } from '../../src/run/types.ts';
import { MemoryStore } from '../../src/store/memory-store.ts';

let n = 0;
const run = (task: string, outcome: RunRecord['outcome'] = 'success'): RunRecord => ({
    id: `r${++n}`,
    task,
    trigger: 'schedule',
    attempt: 1,
    scheduledFor: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:00.000Z', // identical times: order must come from insertion
    durationMs: 0,
    outcome,
    exitCode: outcome === 'success' ? 0 : 1
});

describe('MemoryStore', () => {
    it('lists newest first, even when timestamps tie', () => {
        const store = new MemoryStore();
        const runs = [run('a'), run('b'), run('a')];
        runs.forEach(r => store.recordRun(r));
        expect(store.listRuns().map(r => r.id)).toEqual(runs.map(r => r.id).reverse());
    });

    it('filters by task and outcome and limits the result', () => {
        const store = new MemoryStore();
        const ok = run('a');
        const failed = run('a', 'failure');
        const other = run('b');
        [ok, failed, other].forEach(r => store.recordRun(r));
        expect(store.listRuns({ task: 'a' })).toEqual([failed, ok]);
        expect(store.listRuns({ outcome: 'failure' })).toEqual([failed]);
        expect(store.listRuns({ limit: 1 })).toEqual([other]);
        expect(store.listRuns({ task: 'missing' })).toEqual([]);
    });

    it('keeps at most historyLimit runs per task', () => {
        const store = new MemoryStore({ historyLimit: 2 });
        const [r1, r2, r3] = [run('a'), run('a'), run('a')];
        [r1!, r2!, r3!].forEach(r => store.recordRun(r));
        store.recordRun(run('b'));
        expect(store.listRuns({ task: 'a' })).toEqual([r3, r2]);
        expect(store.listRuns()).toHaveLength(3);
    });

    it('can keep nothing, and rejects a bad limit', () => {
        const store = new MemoryStore({ historyLimit: 0 });
        store.recordRun(run('a'));
        expect(store.listRuns()).toEqual([]);
        expect(() => new MemoryStore({ historyLimit: -1 })).toThrow(RangeError);
        expect(() => new MemoryStore({ historyLimit: 1.5 })).toThrow(RangeError);
    });
});
