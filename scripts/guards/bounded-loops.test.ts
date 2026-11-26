/**
 * Design rule 4 (AGENTS.md): every search is bounded. A loop without a condition is how the
 * old scheduler hung the process; give every loop a condition (and a cap if it searches).
 */
import { describe, expect, it } from 'vitest';
import { describeMatches, findAll, readSources, stripComments } from './lib/source.ts';

const files = readSources(['packages/*/src', 'scripts']);
const code = (text: string) => stripComments(text, { blank: true });

/** `while (true)`, `while (1)`, `for (;;)`, a `for` with an empty condition, `do … while (true)`. */
const UNBOUNDED = /\bwhile\s*\(\s*(?:true|1)\s*\)|\bfor\s*\([^;()]*;\s*;/g;

describe('guard: no loops without a condition', () => {
    it('scans package sources and scripts', () => {
        expect(files.length).toBeGreaterThan(10);
    });

    it('finds none', () => {
        expect(describeMatches(findAll(files, UNBOUNDED, code)), 'give the loop a condition and a cap').toEqual([]);
    });

    it('matches every unbounded form and nothing bounded', () => {
        const bad = 'while (true) {}\nwhile(1){}\nfor (;;) {}\nfor (let i = 0; ; i++) {}\ndo {} while (true);';
        const good = 'while (i < n) {}\nfor (let i = 0; i < n; i++) {}\nfor (const x of xs) {}\n// while (true)\nlog("for (;;)");';
        const scan = (text: string) => findAll([{ path: 's.ts', text }], UNBOUNDED, code);
        expect(scan(bad)).toHaveLength(5);
        expect(scan(good)).toHaveLength(0);
    });
});
