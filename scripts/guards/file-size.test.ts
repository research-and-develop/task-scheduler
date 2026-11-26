/**
 * Design rule 9 (AGENTS.md): small, single-purpose modules. A file past its limit should be
 * split. If a file truly can't be, list it in ALLOWED with its current size and a reason; an
 * entry may only shrink, and must go once the file is back under the limit.
 */
import { describe, expect, it } from 'vitest';
import { readSources } from './lib/source.ts';

const LIMITS = [
    { what: 'package source', dirs: ['packages/*/src'], maxLines: 250 },
    { what: 'test', dirs: ['packages/*/test'], maxLines: 400 },
    { what: 'script', dirs: ['scripts'], maxLines: 250 }
] as const;

/** Files allowed past their limit: path → recorded line count (may only go down). */
const ALLOWED: Readonly<Record<string, number>> = {};

const lineCount = (text: string) => (text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0));

describe('guard: file size', () => {
    for (const limit of LIMITS) {
        it(`${limit.what} files stay within ${limit.maxLines} lines`, () => {
            const files = readSources(limit.dirs);
            expect(files.length).toBeGreaterThan(0);
            const tooLong = files
                .map(file => ({ path: file.path, lines: lineCount(file.text) }))
                .filter(file => file.lines > (ALLOWED[file.path] ?? limit.maxLines))
                .map(file => `${file.path}: ${file.lines} lines (limit ${ALLOWED[file.path] ?? limit.maxLines})`);
            expect(tooLong, 'split the file into smaller modules').toEqual([]);
        });
    }

    it('allowlist entries are still needed', () => {
        const all = new Map(LIMITS.flatMap(limit => readSources(limit.dirs).map(f => [f.path, { lines: lineCount(f.text), max: limit.maxLines }] as const)));
        const stale = Object.keys(ALLOWED).filter(path => {
            const file = all.get(path);
            return file === undefined || file.lines <= file.max;
        });
        expect(stale, 'remove these from ALLOWED').toEqual([]);
    });

    it('counts lines like an editor does', () => {
        expect(lineCount('a\nb\n')).toBe(2);
        expect(lineCount('a\nb')).toBe(2);
        expect(lineCount('')).toBe(0);
    });
});
