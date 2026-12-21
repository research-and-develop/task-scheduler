/**
 * Testing rules (docs/development/testing.md): the suite has no skipped, focused or expected-failure tests. Fix
 * the code, or don't register a test that doesn't apply (see `itIf` in the DST tests).
 */
import { describe, expect, it } from 'vitest';
import { describeMatches, findAll, readSources, stripComments } from './lib/source.ts';

const files = readSources(['packages/*/test', 'scripts/guards']);
const code = (text: string) => stripComments(text, { blank: true });

const SKIPPED = /\b(?:it|test|describe|suite)\.(?:skip|only|todo|fails|skipIf|runIf)\b|\b[xf](?:it|describe)\s*\(/g;

describe('guard: no skipped, focused or expected-failure tests', () => {
    it('scans the test files', () => {
        expect(files.length).toBeGreaterThan(20);
    });

    it('finds none', () => {
        expect(describeMatches(findAll(files, SKIPPED, code)), 'fix the code or remove the test').toEqual([]);
    });

    it('matches every form', () => {
        const scan = (text: string) => findAll([{ path: 's.ts', text }], SKIPPED, code);
        expect(scan('it.skip("a")\ndescribe.only("b")\ntest.todo("c")\nit.fails("d")\nit.skipIf(x)("e")\nxit("f")\nfdescribe("g")')).toHaveLength(7);
        expect(scan('it("a")\ndescribe("b")\n// it.skip("c")\nconst skip = itIf(x);\nexit(1);')).toHaveLength(0);
    });
});
