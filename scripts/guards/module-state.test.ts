/**
 * Design rule 7 (AGENTS.md): no module-level mutable state. Everything hangs off one scheduler
 * instance; a top-level `let`/`var` is shared by every scheduler in the process.
 */
import { describe, expect, it } from 'vitest';
import { describeMatches, findAll, readSources, stripComments } from './lib/source.ts';

const files = readSources(['packages/*/src']);
const code = (text: string) => stripComments(text, { blank: true });

const TOP_LEVEL_MUTABLE = /^(?:export\s+)?(?:let|var)\s/gm;

describe('guard: no module-level let/var in package sources', () => {
    it('scans the package sources', () => {
        expect(files.length).toBeGreaterThan(10);
    });

    it('finds none', () => {
        expect(
            describeMatches(findAll(files, TOP_LEVEL_MUTABLE, code)),
            'keep state on the scheduler instance (or inside a factory function)'
        ).toEqual([]);
    });

    it('matches top-level declarations only', () => {
        const scan = (text: string) => findAll([{ path: 's.ts', text }], TOP_LEVEL_MUTABLE, code);
        expect(scan('let count = 0;\nexport var x = 1;')).toHaveLength(2);
        expect(scan('function f() {\n    let i = 0;\n}\nconst x = 1;')).toHaveLength(0);
    });
});
