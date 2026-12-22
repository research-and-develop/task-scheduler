/** The claim steps, with another process stepping in between them. Real races: `file-claim-processes.test.ts`. */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { claimLease, type ClaimFiles } from '../../src/store/file-claim.ts';
import { CachedFile } from '../../src/store/file-cache.ts';
import { openDir } from '../../src/store/file-io.ts';
import { readLease, writeLease } from '../../src/store/file-lease.ts';
import { readState, type StateDoc } from '../../src/store/file-state.ts';
import { FileStore } from '../../src/store/file-store.ts';
import type { LeaseRequest } from '../../src/store/store.ts';

const root = mkdtempSync(join(tmpdir(), 'task-scheduler-file-claim-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let dirs = 0;
const freshDir = () => openDir(join(root, `store-${++dirs}`));

const T0 = Date.UTC(2026, 0, 1);
const SECOND = 1000;
const as = (owner: string, now = T0): LeaseRequest => ({ owner, now, expiresAfterMs: 30_000 });
const claiming = expect.objectContaining({ code: ErrorCode.STORE_LOCKED, message: expect.stringMatching(/another scheduler is claiming/) });
const locked = expect.objectContaining({ code: ErrorCode.STORE_LOCKED });
const holder = (dir: string) => readLease(join(dir, 'lease.json'))?.owner;

/** One claimer's view of the files. `reading` runs in step 1, between taking the lock and checking it. */
function claimer(dir: string, tag: string, reading: () => void = () => {}): ClaimFiles {
    const state = new CachedFile<StateDoc>(join(dir, 'state.json'), readState);
    const leasePath = join(dir, 'lease.json');
    const get = () => {
        reading();
        return state.get();
    };
    return { dir, tag, flush: false, leasePath, lease: new CachedFile(leasePath, readLease), state: { get } };
}
const stealLock = (dir: string) => writeFileSync(join(dir, 'claim.lock'), 'theirs');

describe('claimLease', () => {
    it('writes nothing if the lock was taken away before the write', () => {
        const dir = freshDir();
        expect(() => claimLease(claimer(dir, 'a', () => stealLock(dir)), as('a'))).toThrow(claiming);
        expect(readdirSync(dir)).toEqual(['claim.lock']);
        expect(readFileSync(join(dir, 'claim.lock'), 'utf8')).toBe('theirs');
    });

    it('holds nothing if the lock was taken away after the write; its lease lets it claim again', () => {
        const dir = freshDir();
        const write: typeof writeLease = (...args) => {
            writeLease(...args);
            stealLock(dir);
        };
        expect(() => claimLease(claimer(dir, 'a'), as('a'), write)).toThrow(claiming);
        expect(holder(dir)).toBe('a');
        rmSync(join(dir, 'claim.lock'));
        expect(claimLease(claimer(dir, 'a'), as('a', T0 + SECOND)).lease.epoch).toBe(2);
        expect(() => claimLease(claimer(dir, 'b'), as('b', T0 + 2 * SECOND))).toThrow(locked);
    });

    it('holds nothing if another lease was written over its own', () => {
        const dir = freshDir();
        const write: typeof writeLease = (path, temp, lease, options) => {
            writeLease(path, temp, lease, options);
            writeLease(path, temp, { ...lease, owner: 'b', nonce: 'theirs' }, options);
        };
        expect(() => claimLease(claimer(dir, 'a'), as('a'), write)).toThrow(claiming);
        expect(existsSync(join(dir, 'claim.lock'))).toBe(false);
    });

    it('gives one of three claimers the store when each finds the lock before it stale', () => {
        const dir = freshDir();
        writeFileSync(join(dir, 'claim.lock'), 'crashed long ago');
        const claimC = () => claimLease(claimer(dir, 'c'), as('c', T0 + 20 * SECOND));
        const claimB = () => claimLease(claimer(dir, 'b', () => expect(claimC().lease.owner).toBe('c')), as('b', T0 + 10 * SECOND));
        const claimA = () => claimLease(claimer(dir, 'a', () => expect(claimB).toThrow(claiming)), as('a'));
        expect(claimA).toThrow(claiming);
        expect(holder(dir)).toBe('c');
        expect(readdirSync(dir)).toEqual(['lease.json']);
    });

    it('holds nothing after freezing for 10 s right before its rename, and leaves the new holder alone', () => {
        const dir = freshDir();
        const other = new FileStore({ dir });
        const write: typeof writeLease = (path, temp, lease, options) =>
            writeLease(path, temp, lease, {
                ...options,
                check: () => {
                    options.check?.();
                    other.claim(as('b', T0 + 10 * SECOND));
                }
            });
        // The new holder's claim cleaned up the temp file, so the late rename can't even happen.
        expect(() => claimLease(claimer(dir, 'a'), as('a'), write)).toThrow(claiming);
        expect(holder(dir)).toBe('b');
        other.renew(as('b', T0 + 20 * SECOND));
    });

    it('never touches the lock while the lease is live, so a waiting scheduler is not in the way of a release', () => {
        const dir = freshDir();
        claimLease(claimer(dir, 'a'), as('a'));
        stealLock(dir);
        expect(() => claimLease(claimer(dir, 'b'), as('b', T0 + SECOND))).toThrow(
            expect.objectContaining({ message: expect.stringContaining('is held by a, renewed 1s ago') })
        );
    });
});

describe('FileStore: renew and release', () => {
    it('refuses to renew a lease that was deleted, or replaced by a claim of another store', () => {
        const store = new FileStore({ dir: freshDir() });
        store.claim(as('a'));
        rmSync(join(store.dir, 'lease.json'));
        expect(() => store.renew(as('a', T0 + SECOND))).toThrow(locked);
        expect(existsSync(join(store.dir, 'lease.json'))).toBe(false);
        new FileStore({ dir: store.dir }).claim(as('a', T0 + SECOND)); // the same owner, but not this claim
        expect(() => store.renew(as('a', T0 + 2 * SECOND))).toThrow(locked);
    });

    it('releases only its own claim', () => {
        const dir = freshDir();
        const [first, second] = [new FileStore({ dir }), new FileStore({ dir })];
        first.claim(as('a'));
        new FileStore({ dir }).release('a');
        expect(holder(dir)).toBe('a');
        second.claim(as('b', T0 + 30 * SECOND));
        first.release('a');
        expect(holder(dir)).toBe('b');
        second.release('b');
        expect(readdirSync(dir)).toEqual([]);
    });

    it('leaves the lease to expire, and says so, if another process keeps the claim lock', () => {
        const store = new FileStore({ dir: freshDir() });
        store.claim(as('a'));
        const lock = join(store.dir, 'claim.lock');
        writeLease(lock, `${lock}.tmp`, { owner: 'b', nonce: '', epoch: 0, expiresAfterMs: 1, renewedAt: T0 }, { flush: false });
        expect(() => store.release('a')).toThrow(claiming);
        expect(holder(store.dir)).toBe('a');
        rmSync(lock);
        store.release('a');
        expect(readdirSync(store.dir)).toEqual([]);
    });
});
