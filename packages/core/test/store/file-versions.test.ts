/** `FileStore` next to files another version of it wrote: rolling deploys, downgrades and upgrades. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import type { RunRecord } from '../../src/run/types.ts';
import { FileStore } from '../../src/store/file-store.ts';
import type { LeaseRequest } from '../../src/store/store.ts';

const root = mkdtempSync(join(tmpdir(), 'task-scheduler-file-versions-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let dirs = 0;
const freshDir = () => {
    const dir = join(root, `store-${++dirs}`);
    mkdirSync(dir);
    return dir;
};

const T0 = Date.UTC(2026, 0, 1);
const as = (owner: string, now = T0): LeaseRequest => ({ owner, now, expiresAfterMs: 30_000 });
const run = (task: string, id: string): RunRecord => ({
    id,
    task,
    trigger: 'manual',
    attempt: 1,
    scheduledFor: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z',
    outcome: 'success'
});
const lines = (dir: string) => readFileSync(join(dir, 'runs.jsonl'), 'utf8').split('\n').filter(line => line !== '');
const writeLines = (dir: string, all: readonly string[]) => writeFileSync(join(dir, 'runs.jsonl'), `${all.join('\n')}\n`);
const ids = (store: FileStore) => store.listRuns({ limit: 100 }).runs.map(record => record.id);

describe('FileStore: a lease.json from a newer version', () => {
    const newer = (dir: string) => {
        const path = join(dir, 'lease.json');
        const lease = { format: 'task-scheduler/file-store-lease', version: 9, owner: 'new', epoch: 6, expiresAfterMs: 60_000, host: { name: 'h' } };
        writeFileSync(path, JSON.stringify(lease));
        utimesSync(path, T0 / 1000, T0 / 1000);
    };

    it("waits for it like any other lease, for as long as its holder asked, then takes over with a higher epoch", () => {
        const dir = freshDir();
        newer(dir);
        const store = new FileStore({ dir });
        expect(() => store.claim(as('old', T0 + 59_999))).toThrow(
            expect.objectContaining({
                code: ErrorCode.STORE_LOCKED,
                message: expect.stringContaining('is held by new, renewed 60s ago; its lease expires at 2026-01-01T00:01:00.000Z')
            })
        );
        expect(store.claim(as('old', T0 + 60_000)).tookOverFrom).toEqual({ owner: 'new', renewedAt: T0 });
        expect(JSON.parse(readFileSync(join(dir, 'lease.json'), 'utf8'))).toMatchObject({ version: 1, owner: 'old', epoch: 7 });
    });
});

describe('FileStore: fields and lines from a newer version', () => {
    it('writes back top-level fields of state.json it does not know', () => {
        const dir = freshDir();
        const state = { format: 'task-scheduler/file-store', version: 1, savedAt: T0, owner: 'z', epoch: 1, nextSeq: 0, tasks: { x: 1 }, later: [1] };
        writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
        const store = new FileStore({ dir });
        store.claim(as('a'));
        store.saveTasks(as('a'), [{ name: 'y', state: 2 }], []);
        store.saveTasks(as('a'), [{ name: 'y', state: 3 }], []);
        expect(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))).toMatchObject({ later: [1], owner: 'a', tasks: { x: 1, y: 3 } });
    });

    it('reads history lines without a version as version 1', () => {
        const dir = freshDir();
        writeLines(dir, [JSON.stringify({ seq: 0, run: run('a', 'old') })]);
        expect(ids(new FileStore({ dir }))).toEqual(['old']);
    });

    it('leaves newer history lines out of listings, and never reuses their sequence numbers', () => {
        const dir = freshDir();
        writeLines(dir, [JSON.stringify({ v: 1, seq: 0, run: run('a', 'one') }), '{"v":2,"seq":7,"what":"ever"}']);
        const store = new FileStore({ dir });
        store.claim(as('a'));
        store.recordRun(run('a', 'two'));
        expect(ids(store)).toEqual(['two', 'one']);
        expect(JSON.parse(lines(dir).at(-1) ?? '')).toMatchObject({ v: 1, seq: 8 });
    });

    it('keeps every newer line exactly as it is through compactions, which still happen, and only when needed', () => {
        const dir = freshDir();
        const later = Array.from({ length: 1500 }, (_, i) => `{"v":2, "seq":${i + 10}, "what":"ever"}`);
        writeLines(dir, [JSON.stringify({ v: 1, seq: 0, run: run('a', 'first') }), ...later]);
        const store = new FileStore({ dir, historyLimit: 1 });
        store.claim(as('a'));
        expect(lines(dir)).toHaveLength(1501); // 1500 newer lines alone are no reason to compact
        for (let i = 0; i < 1002; i++) store.recordRun(run('a', `r${i}`));
        // compacted at the 1003rd line of its own: only the last run is kept, after the newer lines
        expect(lines(dir).slice(0, -1)).toEqual(later);
        expect(ids(store)).toEqual(['r1001']);
        store.recordRun(run('a', 'more'));
        expect(lines(dir)).toHaveLength(1502);
        expect(ids(new FileStore({ dir }))).toEqual(['more', 'r1001']);
    });
});
