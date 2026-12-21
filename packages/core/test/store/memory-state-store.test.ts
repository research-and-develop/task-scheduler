import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { createMemoryStateStore, storeContract } from '../../src/testing.ts';

storeContract({ describe, it }, () => createMemoryStateStore());

describe('createMemoryStateStore', () => {
    const request = (owner: string, now: number) => ({ owner, now, expiresAfterMs: 30_000 });

    it('names the holder and when its lease expires in STORE_LOCKED', () => {
        const store = createMemoryStateStore();
        store.claim(request('host:1:abc', 0));
        expect(() => store.claim(request('other', 5_000))).toThrow(
            expect.objectContaining({
                code: ErrorCode.STORE_LOCKED,
                message: expect.stringContaining('held by host:1:abc, renewed 5s ago; its lease expires at 1970-01-01T00:00:30.000Z')
            })
        );
    });

    it('changes nothing when a value in a save is not JSON', async () => {
        const store = createMemoryStateStore();
        store.claim(request('a', 0));
        store.saveTasks(request('a', 0), [{ name: 'x', state: 1 }], []);
        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;
        expect(() => store.saveTasks(request('a', 0), [{ name: 'y', state: 2 }, { name: 'z', state: cyclic }], ['x'])).toThrow();
        store.release('a');
        expect((await store.claim(request('a', 0))).tasks).toEqual([{ name: 'x', state: 1 }]);
    });

    it('keeps history like MemoryStore', async () => {
        const store = createMemoryStateStore({ historyLimit: 1 });
        const run = (id: string) => ({ id, task: 't', trigger: 'manual' as const, attempt: 1, scheduledFor: '2026-01-01T00:00:00Z', startedAt: '2026-01-01T00:00:00Z' });
        store.recordRun(run('a'));
        store.recordRun(run('b'));
        expect((await store.listRuns({ limit: 10 })).runs.map(r => r.id)).toEqual(['b']);
    });
});
