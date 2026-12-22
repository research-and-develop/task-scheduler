import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { takeClaimLock, type ClaimLockOptions } from '../../src/store/claim-lock.ts';
import { createFile } from '../../src/store/file-write.ts';

const root = mkdtempSync(join(tmpdir(), 'task-scheduler-claim-lock-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let dirs = 0;
const freshDir = () => {
    const dir = join(root, `store-${++dirs}`);
    mkdirSync(dir);
    return dir;
};

const T0 = Date.UTC(2026, 0, 1);
const take = (dir: string, options: Partial<ClaimLockOptions> = {}) => takeClaimLock({ dir, tag: 'me', owner: 'a', now: T0, ...options });
const claiming = expect.objectContaining({ code: ErrorCode.STORE_LOCKED, message: expect.stringMatching(/: another scheduler is claiming this store$/) });
const lockFile = (dir: string) => join(dir, 'claim.lock');
const writeLock = (dir: string, modifiedMs: number, text = 'theirs') => {
    writeFileSync(lockFile(dir), text);
    utimesSync(lockFile(dir), modifiedMs / 1000, modifiedMs / 1000);
};
const failing = (code: string) => () => {
    throw Object.assign(new Error(code), { code });
};

describe('takeClaimLock', () => {
    it("creates claim.lock with the scheduler's time, and release deletes it", () => {
        const dir = freshDir();
        const lock = take(dir);
        expect(JSON.parse(readFileSync(lockFile(dir), 'utf8'))).toMatchObject({ owner: 'a' });
        expect(statSync(lockFile(dir)).mtimeMs).toBe(T0);
        lock.check();
        lock.release();
        expect(readdirSync(dir)).toEqual([]);
    });

    it('refuses with STORE_LOCKED while another process keeps a fresh one, and leaves it alone', () => {
        for (const age of [0, 9_999, -9_999]) {
            const dir = freshDir();
            writeLock(dir, T0 - age);
            expect(() => take(dir)).toThrow(claiming);
            expect(readFileSync(lockFile(dir), 'utf8')).toBe('theirs');
        }
    });

    it('gets it when the other process gives it back between two tries', () => {
        const dir = freshDir();
        writeLock(dir, T0);
        let tries = 0;
        const create: typeof createFile = (...args) => {
            if (++tries === 3) unlinkSync(lockFile(dir));
            createFile(...args);
        };
        take(dir, { create }).check();
    });

    it('breaks one of 10 s or more, whichever way the clock moved, even with a single try', () => {
        for (const age of [10_000, -10_000]) {
            const dir = freshDir();
            writeLock(dir, T0 - age);
            take(dir, { tries: 1 }).check();
            expect(readdirSync(dir)).toEqual(['claim.lock']);
        }
    });

    it('breaks at most one: a second stale lock right after it means somebody else is claiming', () => {
        const dir = freshDir();
        const create = () => {
            writeLock(dir, T0 - 60_000);
            failing('EEXIST')();
        };
        expect(() => take(dir, { create })).toThrow(claiming);
    });

    it('check() throws and release() deletes nothing once the lock is gone or somebody else has it', () => {
        const dir = freshDir();
        const lock = take(dir);
        unlinkSync(lockFile(dir));
        expect(() => lock.check()).toThrow(claiming);
        lock.release();
        writeLock(dir, T0);
        expect(() => lock.check()).toThrow(claiming);
        lock.release();
        expect(existsSync(lockFile(dir))).toBe(true);
    });

    it.each(['EPERM', 'EACCES'])('tries again after %s with no lock there (Windows still deleting the last one)', code => {
        const dir = freshDir();
        let tries = 0;
        const create: typeof createFile = (...args) => (++tries < 3 ? failing(code)() : createFile(...args));
        take(dir, { create }).check();
        expect(() => take(freshDir(), { create: failing(code) })).toThrow(claiming); // the directory itself is writable
    });

    it('fails with INTERNAL and the path on any other error', () => {
        const dir = freshDir();
        const failure = expect.objectContaining({ code: ErrorCode.INTERNAL, message: `couldn't write ${lockFile(dir)}: ENOSPC` });
        expect(() => take(dir, { create: failing('ENOSPC') })).toThrow(failure);
    });
});
