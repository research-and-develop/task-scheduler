import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { FileStore } from '../../src/store/file-store.ts';
import type { LeaseRequest } from '../../src/store/store.ts';
import { storeContract } from '../../src/testing.ts';

const root = mkdtempSync(join(tmpdir(), 'task-scheduler-file-store-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let dirs = 0;
const freshDir = () => join(root, `store-${++dirs}`);

storeContract({ describe, it }, () => new FileStore({ dir: freshDir() }));
describe('with flush: false', () => storeContract({ describe, it }, () => new FileStore({ dir: freshDir(), flush: false })));

const T0 = Date.UTC(2026, 0, 1);
const as = (owner: string, now = T0): LeaseRequest => ({ owner, now, expiresAfterMs: 30_000 });
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
const code = (code: string, message?: string) => expect.objectContaining({ code, ...(message === undefined ? {} : { message: expect.stringContaining(message) }) });

/** Whether this machine lets us make symlinks (Windows needs developer mode or admin rights). */
const canSymlink = (() => {
    const dir = join(root, 'symlink-probe');
    mkdirSync(dir);
    try {
        writeFileSync(join(dir, 'target'), '{}');
        symlinkSync(join(dir, 'target'), join(dir, 'link'));
        return true;
    } catch {
        return false;
    }
})();
const isRoot = process.getuid?.() === 0;
const itIf = (applies: boolean) => (applies ? it : (() => {}) as unknown as typeof it);

describe('FileStore', () => {
    it('creates the directory and writes a readable state.json with the save time, owner and epoch', () => {
        const dir = join(freshDir(), 'nested');
        const store = new FileStore({ dir });
        const claim = store.claim(as('a'));
        expect(claim).toEqual({ tasks: [], location: store.dir });
        store.saveTasks(as('a', T0 + 5), [{ name: 'x', state: { v: 1, runCount: 2 } }], []);
        const text = readFileSync(join(dir, 'state.json'), 'utf8');
        expect(text).toContain('\n  "tasks": {\n');
        expect(JSON.parse(text)).toEqual({
            format: 'task-scheduler/file-store',
            version: 1,
            savedAt: T0 + 5,
            owner: 'a',
            epoch: 1,
            nextSeq: 0,
            tasks: { x: { v: 1, runCount: 2 } }
        });
        expect(readJson(join(dir, 'lease.json'))).toEqual({
            format: 'task-scheduler/file-store-lease',
            version: 1,
            owner: 'a',
            host: hostname(),
            pid: process.pid,
            epoch: 1,
            nonce: expect.stringMatching(/^[0-9a-f-]{36}$/),
            expiresAfterMs: 30_000,
            claimedAt: new Date(T0).toISOString()
        });
        expect(statSync(join(dir, 'lease.json')).mtimeMs).toBe(T0);
    });

    it("renews by setting lease.json's modification time, without rewriting it", () => {
        const dir = freshDir();
        const store = new FileStore({ dir });
        store.claim(as('a'));
        const text = readFileSync(join(dir, 'lease.json'), 'utf8');
        store.renew(as('a', T0 + 10_000));
        expect(readFileSync(join(dir, 'lease.json'), 'utf8')).toBe(text);
        expect(statSync(join(dir, 'lease.json')).mtimeMs).toBe(T0 + 10_000);
        const other = new FileStore({ dir });
        expect(() => other.claim(as('b', T0 + 39_999))).toThrow(code(ErrorCode.STORE_LOCKED, 'renewed 30s ago'));
        expect(other.claim(as('b', T0 + 40_000)).tookOverFrom).toEqual({ owner: 'a', renewedAt: T0 + 10_000 });
    });

    it('notices changes another instance makes, though it reuses what it wrote itself', () => {
        const dir = freshDir();
        const first = new FileStore({ dir });
        first.claim(as('a'));
        first.saveTasks(as('a'), [{ name: 'x', state: 1 }], []);
        first.renew(as('a', T0 + 10_000));
        const second = new FileStore({ dir });
        second.claim(as('b', T0 + 40_000));
        second.saveTasks(as('b', T0 + 40_000), [{ name: 'y', state: 2 }], []);
        expect(() => first.renew(as('a', T0 + 40_001))).toThrow(code(ErrorCode.STORE_LOCKED, 'is held by b'));
        expect(() => first.saveTasks(as('a', T0 + 40_001), [], [])).toThrow(code(ErrorCode.STORE_LOCKED));
        second.release('b');
        expect(first.claim(as('a', T0 + 40_002)).tasks).toEqual([{ name: 'x', state: 1 }, { name: 'y', state: 2 }]);
    });

    it('picks up a state.json edited by hand while it holds the store', () => {
        const dir = freshDir();
        const store = new FileStore({ dir });
        store.claim(as('a'));
        store.saveTasks(as('a'), [{ name: 'x', state: 1 }], []);
        const edited = { ...readJson(join(dir, 'state.json')), tasks: { x: 1, added: 'by hand' } };
        writeFileSync(join(dir, 'state.json'), JSON.stringify(edited));
        store.saveTasks(as('a'), [{ name: 'x', state: 2 }], []);
        expect(readJson(join(dir, 'state.json')).tasks).toEqual({ x: 2, added: 'by hand' });
    });

    it('needs a directory', () => {
        expect(() => new FileStore({ dir: '' })).toThrow(TypeError);
        expect(() => new FileStore({ dir: freshDir(), historyLimit: -1 })).toThrow(RangeError);
    });

    it('refuses a second instance while the lease is live, naming the holder and the directory', () => {
        const dir = freshDir();
        new FileStore({ dir }).claim(as('host:1:abc'));
        const second = new FileStore({ dir });
        expect(() => second.claim(as('b', T0 + 29_999))).toThrow(code(ErrorCode.STORE_LOCKED, 'is held by host:1:abc, renewed 30s ago'));
        expect(() => second.claim(as('b', T0 + 29_999))).toThrow(code(ErrorCode.STORE_LOCKED, second.dir));
    });

    it('reports a holder that never released when it takes over, and none after a release', () => {
        const dir = freshDir();
        const first = new FileStore({ dir });
        first.claim(as('a'));
        first.renew(as('a', T0 + 10_000));
        const second = new FileStore({ dir });
        expect(second.claim(as('b', T0 + 40_000)).tookOverFrom).toEqual({ owner: 'a', renewedAt: T0 + 10_000 });
        second.release('b');
        expect(existsSync(join(dir, 'lease.json'))).toBe(false);
        expect(new FileStore({ dir }).claim(as('c', T0 + 40_001)).tookOverFrom).toBeUndefined();
    });

    it('gives each claim a higher epoch, also after a release deleted the lease', () => {
        const dir = freshDir();
        const store = new FileStore({ dir });
        store.claim(as('a'));
        store.saveTasks(as('a'), [], []);
        store.release('a');
        store.claim(as('b'));
        expect(readJson(join(dir, 'lease.json')).epoch).toBe(2);
        store.saveTasks(as('b'), [], []);
        expect(readJson(join(dir, 'state.json'))).toMatchObject({ owner: 'b', epoch: 2 });
    });

    it('refuses a save from an older holder that got past the lease check after a takeover', () => {
        const dir = freshDir();
        const old = new FileStore({ dir });
        old.claim(as('a'));
        const lease = readFileSync(join(dir, 'lease.json'), 'utf8');
        const current = new FileStore({ dir });
        current.claim(as('b', T0 + 30_000));
        current.saveTasks(as('b', T0 + 30_000), [{ name: 'x', state: 'b' }], []);
        writeFileSync(join(dir, 'lease.json'), lease); // the moment between a's lease check and its rename
        expect(() => old.saveTasks(as('a', T0 + 30_001), [{ name: 'x', state: 'a' }], [])).toThrow(
            code(ErrorCode.STORE_LOCKED, 'was saved by b (epoch 2) after this scheduler claimed the store (epoch 1)')
        );
        expect(readJson(join(dir, 'state.json')).tasks).toEqual({ x: 'b' });
    });

    it("changes nothing when a state can't be JSON, and says which task it is", () => {
        const dir = freshDir();
        const store = new FileStore({ dir });
        store.claim(as('a'));
        store.saveTasks(as('a'), [{ name: 'x', state: 1 }], []);
        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;
        expect(() => store.saveTasks(as('a'), [{ name: 'fine', state: 2 }, { name: 'y', state: cyclic }], ['x'])).toThrow(
            code(ErrorCode.INVALID_ARGUMENT, `the state of task "y" can't be saved as JSON: Converting circular structure`)
        );
        expect(readJson(join(dir, 'state.json')).tasks).toEqual({ x: 1 });
        expect(readdirSync(dir).filter(name => name.endsWith('.tmp'))).toEqual([]);
    });

    it('keeps a task named __proto__ as a plain name', () => {
        const store = new FileStore({ dir: freshDir() });
        store.claim(as('a'));
        store.saveTasks(as('a'), [{ name: '__proto__', state: { v: 1 } }, { name: 'constructor', state: 2 }], []);
        store.release('a');
        const { tasks } = store.claim(as('a'));
        expect(tasks).toEqual([{ name: '__proto__', state: { v: 1 } }, { name: 'constructor', state: 2 }]);
    });

    it('ignores fields it does not know, and deletes temp files and broken locks a crash left behind', () => {
        const dir = freshDir();
        mkdirSync(dir);
        const state = { format: 'task-scheduler/file-store', version: 1, savedAt: T0, owner: 'z', epoch: 4, nextSeq: 0, tasks: { x: 1 }, extra: true };
        writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
        writeFileSync(join(dir, 'state.123-abcd.tmp'), '{"half":');
        writeFileSync(join(dir, 'lease.123-abcd.tmp'), '');
        writeFileSync(join(dir, 'claim.lock.123-abcd.stale'), '');
        writeFileSync(join(dir, 'notes.tmp'), 'not ours');
        const claim = new FileStore({ dir }).claim(as('a'));
        expect(claim.tasks).toEqual([{ name: 'x', state: 1 }]);
        expect(claim.lastSavedAt).toBe(T0);
        expect(readdirSync(dir).sort()).toEqual(['lease.json', 'notes.tmp', 'state.json']);
        expect(readJson(join(dir, 'lease.json')).epoch).toBe(5);
    });
});

describe('FileStore: files it cannot use', () => {
    const withFile = (name: string, text: string) => {
        const dir = freshDir();
        mkdirSync(dir);
        writeFileSync(join(dir, name), text);
        return new FileStore({ dir });
    };
    const valid = { format: 'task-scheduler/file-store', version: 1, savedAt: T0, owner: 'z', epoch: 1, nextSeq: 0, tasks: {} };

    it.each([
        ['state.json', '{"format": "task-sch', "isn't valid JSON"],
        ['state.json', '[]', "isn't a task-scheduler state file"],
        ['state.json', JSON.stringify({ ...valid, format: 'other' }), "isn't a task-scheduler state file"],
        ['state.json', JSON.stringify({ ...valid, version: 'one' }), 'has no valid "version"'],
        ['state.json', JSON.stringify({ ...valid, tasks: [] }), 'is missing savedAt, owner, epoch, nextSeq or tasks']
    ])('%s containing %s fails claim with STORE_INVALID, the path and the way out', (name, text, problem) => {
        const store = withFile(name, text);
        expect(() => store.claim(as('a'))).toThrow(code(ErrorCode.STORE_INVALID, `${name} ${problem}`));
        expect(() => store.claim(as('a'))).toThrow(code(ErrorCode.STORE_INVALID, 'restore it from a backup, or move it aside'));
        expect(readdirSync(store.dir)).toEqual(['state.json']); // the claim lock is given back
    });

    const lease = { format: 'task-scheduler/file-store-lease', version: 1, owner: 'z', epoch: 1, expiresAfterMs: 30_000 };
    it.each([
        ['nothing', '', "isn't valid JSON"],
        ['garbage', 'garbage', "isn't valid JSON"],
        ['no format', JSON.stringify({ ...lease, format: undefined }), `isn't a lease (it needs "format": "task-scheduler/file-store-lease")`],
        ['no owner', JSON.stringify({ ...lease, owner: undefined }), "isn't a lease (its owner, epoch or expiresAfterMs is missing or wrong)"],
        ['no epoch', JSON.stringify({ ...lease, epoch: -1 }), "isn't a lease"],
        ['a zero expiry', JSON.stringify({ ...lease, expiresAfterMs: 0 }), "isn't a lease"],
        ['an expiry of over an hour', JSON.stringify({ ...lease, expiresAfterMs: 3_600_001 }), "isn't a lease"]
    ])('lease.json with %s fails claim with STORE_INVALID, saying to delete it', (_case, text, problem) => {
        const store = withFile('lease.json', text);
        expect(() => store.claim(as('a'))).toThrow(code(ErrorCode.STORE_INVALID, `lease.json ${problem}`));
        expect(() => store.claim(as('a'))).toThrow(code(ErrorCode.STORE_INVALID, 'delete it (with the scheduler stopped); it holds no task state'));
    });

    it('refuses state written by a newer version, and leaves it untouched', () => {
        const text = JSON.stringify({ ...valid, version: 2 });
        const store = withFile('state.json', text);
        expect(() => store.claim(as('a'))).toThrow(code(ErrorCode.STORE_INVALID, 'was written by a newer version of the scheduler (format version 2'));
        expect(readFileSync(join(store.dir, 'state.json'), 'utf8')).toBe(text);
        expect(existsSync(join(store.dir, 'lease.json'))).toBe(false);
    });

    itIf(canSymlink)('refuses a state.json or lease.json that is a symbolic link', () => {
        for (const name of ['state.json', 'lease.json']) {
            const dir = freshDir();
            mkdirSync(dir);
            writeFileSync(join(dir, 'elsewhere.json'), JSON.stringify(valid));
            symlinkSync(join(dir, 'elsewhere.json'), join(dir, name));
            expect(() => new FileStore({ dir }).claim(as('a'))).toThrow(
                code(ErrorCode.STORE_INVALID, `${name} is a symbolic link, which the store refuses to follow; delete the link`)
            );
        }
    });

    it('fails claim with INTERNAL and the path when the directory cannot be created', () => {
        const file = freshDir();
        writeFileSync(file, 'a file, not a directory');
        const store = new FileStore({ dir: join(file, 'store') });
        expect(() => store.claim(as('a'))).toThrow(code(ErrorCode.INTERNAL, `couldn't create the directory ${join(file, 'store')}`));
    });

    itIf(process.platform !== 'win32' && !isRoot)('fails claim, not the first save, on a directory it cannot write', () => {
        const dir = freshDir();
        mkdirSync(dir);
        chmodSync(dir, 0o500);
        try {
            expect(() => new FileStore({ dir }).claim(as('a'))).toThrow(code(ErrorCode.INTERNAL, `couldn't write ${join(dir, 'claim.lock')}`));
        } finally {
            chmodSync(dir, 0o700);
        }
    });

    itIf(process.platform !== 'win32')('creates the directory for its owner only, and files only the owner can read', () => {
        const dir = freshDir();
        const store = new FileStore({ dir });
        store.claim(as('a'));
        store.saveTasks(as('a'), [], []);
        expect(statSync(dir).mode & 0o777).toBe(0o700);
        expect(statSync(join(dir, 'state.json')).mode & 0o077).toBe(0);
        expect(statSync(join(dir, 'lease.json')).mode & 0o077).toBe(0);
    });
});
