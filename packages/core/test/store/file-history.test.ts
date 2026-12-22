import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { RunRecord } from '../../src/run/types.ts';
import { FileStore } from '../../src/store/file-store.ts';

const root = mkdtempSync(join(tmpdir(), 'task-scheduler-file-history-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let dirs = 0;
const freshDir = () => {
    const dir = join(root, `store-${++dirs}`);
    mkdirSync(dir);
    return dir;
};

const as = (owner: string, now = 0) => ({ owner, now, expiresAfterMs: 30_000 });
let ids = 0;
const run = (task: string, id = `r${++ids}`): RunRecord => ({
    id,
    task,
    trigger: 'manual',
    attempt: 1,
    scheduledFor: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 1000,
    outcome: 'success',
    exitCode: 0
});
const lines = (dir: string) => readFileSync(join(dir, 'runs.jsonl'), 'utf8').split('\n').filter(line => line !== '');
const seqs = (dir: string) => lines(dir).map(line => (JSON.parse(line) as { seq: number }).seq);
const listed = (store: FileStore, query: { tasks?: string[]; limit?: number; cursor?: string } = {}) =>
    store.listRuns({ limit: 100, ...query }).runs.map(record => record.id);

describe('FileStore history', () => {
    it('appends one { v, seq, run } line per run and reads them back in a new instance', () => {
        const dir = freshDir();
        const store = new FileStore({ dir });
        store.recordRun(run('a', 'one'));
        store.recordRun(run('b', 'two'));
        expect(lines(dir).map(line => JSON.parse(line) as unknown)).toEqual([
            { v: 1, seq: 0, run: run('a', 'one') },
            { v: 1, seq: 1, run: run('b', 'two') }
        ]);
        expect(listed(new FileStore({ dir }))).toEqual(['two', 'one']);
    });

    it('cuts a torn last line at claim, so the next append starts on a line of its own', () => {
        const dir = freshDir();
        const store = new FileStore({ dir });
        store.recordRun(run('a', 'whole'));
        appendFileSync(join(dir, 'runs.jsonl'), '{"v":1,"seq":1,"run":{"id":"torn"');
        const next = new FileStore({ dir });
        next.claim(as('a'));
        next.recordRun(run('a', 'after'));
        expect(seqs(dir)).toEqual([0, 1]);
        expect(listed(next)).toEqual(['after', 'whole']);
    });

    it('reads past a torn line without changing the file when it does not hold the lease', () => {
        const dir = freshDir();
        new FileStore({ dir }).recordRun(run('a', 'whole'));
        appendFileSync(join(dir, 'runs.jsonl'), '{"seq":1');
        const before = readFileSync(join(dir, 'runs.jsonl'), 'utf8');
        expect(listed(new FileStore({ dir }))).toEqual(['whole']);
        expect(readFileSync(join(dir, 'runs.jsonl'), 'utf8')).toBe(before);
    });

    it('skips lines that are not runs', () => {
        const dir = freshDir();
        writeFileSync(join(dir, 'runs.jsonl'), `not json\n{"seq":-1,"run":{}}\n${JSON.stringify({ v: 1, seq: 2, run: { task: 'a', startedAt: 'x' } })}\n${JSON.stringify({ v: 1, seq: 3, run: run('a', 'ok') })}\n`);
        const store = new FileStore({ dir });
        expect(listed(store)).toEqual(['ok']);
        store.recordRun(run('a', 'next'));
        expect(lines(dir).at(-1)).toBe(JSON.stringify({ v: 1, seq: 4, run: run('a', 'next') }));
    });

    it("continues from state.json's nextSeq when runs.jsonl lost its newest lines", () => {
        const dir = freshDir();
        const store = new FileStore({ dir });
        store.claim(as('a'));
        for (let i = 0; i < 5; i++) store.recordRun(run('a'));
        store.saveTasks(as('a'), [], []);
        writeFileSync(join(dir, 'runs.jsonl'), lines(dir).slice(0, 2).join('\n') + '\n');
        const next = new FileStore({ dir });
        next.claim(as('a'));
        next.recordRun(run('a'));
        expect(seqs(dir)).toEqual([0, 1, 5]);
    });

    it('sees runs another instance recorded after it first read the file', () => {
        const dir = freshDir();
        const writer = new FileStore({ dir });
        const reader = new FileStore({ dir });
        writer.recordRun(run('a', 'first'));
        expect(listed(reader)).toEqual(['first']);
        writer.recordRun(run('a', 'second'));
        expect(listed(reader)).toEqual(['second', 'first']);
    });

    it('records nothing with historyLimit 0', () => {
        const dir = freshDir();
        const store = new FileStore({ dir, historyLimit: 0 });
        store.recordRun(run('a'));
        expect(listed(store)).toEqual([]);
    });

    it('lists only the last historyLimit runs per task', () => {
        const store = new FileStore({ dir: freshDir(), historyLimit: 2 });
        for (const id of ['a1', 'a2', 'a3']) store.recordRun(run('a', id));
        store.recordRun(run('b', 'b1'));
        expect(listed(store)).toEqual(['b1', 'a3', 'a2']);
    });
});

describe('FileStore history next to another writer', () => {
    it('notices a file replaced by one of the same size', () => {
        const dir = freshDir();
        const store = new FileStore({ dir });
        store.recordRun(run('a', 'one'));
        expect(listed(store)).toEqual(['one']);
        const other = readFileSync(join(dir, 'runs.jsonl'), 'utf8').replace('"one"', '"two"');
        writeFileSync(join(dir, 'other'), other);
        renameSync(join(dir, 'other'), join(dir, 'runs.jsonl')); // as a compaction does
        expect(listed(store)).toEqual(['two']);
    });

    it('sees a run another instance added just before its own append, and keeps it when compacting', () => {
        const dir = freshDir();
        const store = new FileStore({ dir, historyLimit: 1 });
        store.recordRun(run('a', 'a1'));
        appendFileSync(join(dir, 'runs.jsonl'), `${JSON.stringify({ v: 1, seq: 1, run: run('b', 'b1') })}\n`);
        store.recordRun(run('a', 'a2'));
        expect(listed(store)).toEqual(['a2', 'b1']);
        for (let i = 0; i < 1100; i++) store.recordRun(run('a', `more${i}`));
        expect(lines(dir).length).toBeLessThan(1000);
        expect(listed(store)).toEqual(['more1099', 'b1']);
    });

    it('refuses to record after a claim once the lease is lost or released, so two writers never mix', () => {
        const dir = freshDir();
        const [old, current] = [new FileStore({ dir }), new FileStore({ dir })];
        old.claim(as('a'));
        old.recordRun(run('x', 'before'));
        current.claim(as('b', 30_000));
        const locked = (message: string) => expect.objectContaining({ code: 'STORE_LOCKED', message: expect.stringContaining(message) });
        expect(() => old.recordRun(run('x', 'lost'))).toThrow(locked('is held by b, renewed 0s ago'));
        current.recordRun(run('x', 'after'));
        current.release('b');
        expect(() => current.recordRun(run('x', 'late'))).toThrow(locked("this scheduler doesn't hold the lease"));
        expect(listed(new FileStore({ dir }))).toEqual(['after', 'before']);
        expect(seqs(dir)).toEqual([0, 1]);
    });
});

describe('FileStore history compaction', () => {
    it('rewrites runs.jsonl once it holds more than twice what it keeps plus 1000 lines; old cursors still work', () => {
        const dir = freshDir();
        const store = new FileStore({ dir, historyLimit: 2 });
        store.recordRun(run('a', 'a1'));
        store.recordRun(run('a', 'a2'));
        const cursor = store.listRuns({ tasks: ['a'], limit: 1 }).next as string;
        expect(cursor).toBe('f:1');
        // the index keeps 4 (2 per task), so the file is compacted at its 1009th line
        for (let i = 0; i < 1006; i++) store.recordRun(run('b'));
        expect(lines(dir)).toHaveLength(1008);
        store.recordRun(run('b', 'last'));
        expect(seqs(dir)).toEqual([0, 1, 1007, 1008]);
        expect(listed(store, { tasks: ['a'], cursor })).toEqual(['a1']);
        expect(listed(store, { tasks: ['b'], limit: 1 })).toEqual(['last']);
        store.recordRun(run('b'));
        expect(seqs(dir)).toEqual([0, 1, 1007, 1008, 1009]);
    });

    it('compacts at claim when the file is already over, so a crash loop cannot let it grow', () => {
        const dir = freshDir();
        const text = Array.from({ length: 1100 }, (_, seq) => JSON.stringify({ v: 1, seq, run: run('a') })).join('\n') + '\n';
        writeFileSync(join(dir, 'runs.jsonl'), text);
        const store = new FileStore({ dir, historyLimit: 5 });
        store.claim(as('a'));
        expect(seqs(dir)).toEqual([1095, 1096, 1097, 1098, 1099]);
        store.recordRun(run('a'));
        expect(seqs(dir).at(-1)).toBe(1100);
    });
});
