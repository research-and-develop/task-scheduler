import { closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { FileStore } from '../../src/store/file-store.ts';
import { writeAtomic } from '../../src/store/file-write.ts';
import { FS_TRIES, retrying } from '../../src/store/fs-retry.ts';

const root = mkdtempSync(join(tmpdir(), 'task-scheduler-fs-retry-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const itIf = (applies: boolean) => (applies ? it : (() => {}) as unknown as typeof it);
const onWindows = process.platform === 'win32';

/** Opens a file the way antivirus or an editor may: nobody else can open, replace or delete it (libuv's UV_FS_O_EXLOCK). */
const openExclusively = (path: string) => openSync(path, constants.O_RDONLY | 0x1000_0000);
const as = (owner: string, now = 0) => ({ owner, now, expiresAfterMs: 30_000 });

/** An operation that fails `failures` times with `code`, then works. */
function flaky(failures: number, code: string) {
    let calls = 0;
    const operation = () => {
        if (++calls <= failures) throw Object.assign(new Error(code), { code });
        return 'done';
    };
    return { operation, calls: () => calls };
}

describe('retrying', () => {
    it.each(['EPERM', 'EBUSY', 'EACCES'])('on Windows, tries again after %s, pausing in between', code => {
        const sleeps: number[] = [];
        const { operation } = flaky(3, code);
        expect(retrying(operation, { platform: 'win32', sleep: ms => void sleeps.push(ms) })).toBe('done');
        expect(sleeps).toEqual([30, 30, 30]);
    });

    it('gives up with the last error after a fixed number of tries', () => {
        const { operation, calls } = flaky(Infinity, 'EBUSY');
        expect(() => retrying(operation, { platform: 'win32', sleep: () => {} })).toThrow('EBUSY');
        expect(calls()).toBe(FS_TRIES);
    });

    it('fails at once with any other error, and on systems where an open file blocks nothing', () => {
        for (const [code, platform] of [['ENOSPC', 'win32'], ['EACCES', 'linux']] as const) {
            const { operation, calls } = flaky(1, code);
            expect(() => retrying(operation, { platform, sleep: () => {} })).toThrow(code);
            expect(calls()).toBe(1);
        }
    });

    itIf(onWindows)('gets past a file another program had open for a moment', () => {
        const [from, to] = [join(root, 'from'), join(root, 'to')];
        writeFileSync(from, 'new');
        writeFileSync(to, 'old');
        const fd = openExclusively(to);
        let sleeps = 0;
        retrying(() => renameSync(from, to), { sleep: () => void (++sleeps === 2 && closeSync(fd)) });
        expect(readFileSync(to, 'utf8')).toBe('new');
        expect(sleeps).toBe(2);
    });

    itIf(onWindows)('a FileStore fails with INTERNAL naming the file and what to do, and works again once it is closed', () => {
        const store = new FileStore({ dir: join(root, 'busy') });
        store.claim(as('a'));
        store.saveTasks(as('a'), [{ name: 'x', state: 1 }], []);
        const fd = openExclusively(join(store.dir, 'state.json'));
        const failure = expect.objectContaining({
            code: ErrorCode.INTERNAL,
            message: expect.stringMatching(/^couldn't write .*state\.json: .*; if another program has it open \(an editor, antivirus, a backup\), close it$/)
        });
        try {
            expect(() => store.saveTasks(as('a'), [{ name: 'x', state: 2 }], [])).toThrow(failure);
        } finally {
            closeSync(fd);
        }
        expect(readdirSync(store.dir).sort()).toEqual(['lease.json', 'state.json']);
        store.saveTasks(as('a'), [{ name: 'x', state: 2 }], []);
        store.release('a');
        expect(store.claim(as('b')).tasks).toEqual([{ name: 'x', state: 2 }]);
    });
});

describe('writeAtomic', () => {
    it('leaves no temp file and the old content when the check before the rename throws', () => {
        const [path, temp] = [join(root, 'checked.json'), join(root, 'checked.tmp')];
        writeAtomic(path, temp, 'old', { flush: true });
        const check = () => {
            expect(readFileSync(temp, 'utf8')).toBe('new'); // written, and not in place yet
            throw new Error('not any more');
        };
        expect(() => writeAtomic(path, temp, 'new', { flush: true, check })).toThrow('not any more');
        expect(readFileSync(path, 'utf8')).toBe('old');
        expect(existsSync(temp)).toBe(false);
    });

    it('leaves no temp file when the rename fails', () => {
        const [path, temp] = [join(root, 'a-directory'), join(root, 'renamed.tmp')];
        mkdirSync(path);
        expect(() => writeAtomic(path, temp, 'text', { flush: false })).toThrow(expect.objectContaining({ code: ErrorCode.INTERNAL }));
        expect(existsSync(temp)).toBe(false);
    });
});
