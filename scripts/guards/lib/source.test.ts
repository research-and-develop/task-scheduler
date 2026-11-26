import { describe, expect, it } from 'vitest';
import { findAll, lineAt, readSources, stripComments } from './source.ts';

describe('stripComments', () => {
    it('removes line and block comments but keeps every newline', () => {
        const code = 'a(); // setTimeout(x)\n/* while (true)\n */ b();';
        const out = stripComments(code);
        expect(out).not.toMatch(/setTimeout|while/);
        expect(out.split('\n')).toHaveLength(3);
        expect(out).toContain('a();');
        expect(out).toContain('b();');
    });

    it('does not mistake // or /* inside strings and templates for comments', () => {
        const code = `const url = "http://x"; const glob = '/* not a comment'; const t = \`a // b\`; next();`;
        expect(stripComments(code)).toContain('next();');
        expect(stripComments(code)).toContain('http://x');
    });

    it('skips regex literals, including ones containing quotes and slashes', () => {
        const code = 'const r = /"runOnStart" only applies/; const s = /a\\/\\/b/g; const after = 1; // gone';
        const out = stripComments(code);
        expect(out).toContain('const after = 1;');
        expect(out).not.toContain('gone');
    });

    it('treats a slash after a value as division', () => {
        const out = stripComments('const half = total / 2; // note\nconst x = (a) / b;');
        expect(out).toContain('const half = total / 2;');
        expect(out).not.toContain('note');
        expect(out).toContain('const x = (a) / b;');
    });

    it('handles template expressions with nested braces and strings', () => {
        const code = 'const s = `${obj.map(x => { return "}"; })} done`; after(); // c';
        const out = stripComments(code);
        expect(out).toContain('after();');
        expect(out).not.toContain('// c');
    });

    it('with blank, empties strings, templates and regexes but keeps code', () => {
        const code = `log('while (true)'); const r = /setTimeout\\(/; const t = \`Date.now() \${now()}\`;`;
        const out = stripComments(code, { blank: true });
        expect(out).not.toMatch(/while \(true\)|setTimeout|Date\.now/);
        expect(out).toContain('now()');
        expect(out).toHaveLength(code.length);
    });
});

describe('source helpers', () => {
    it('counts lines from 1', () => {
        expect(lineAt('a\nb\nc', 0)).toBe(1);
        expect(lineAt('a\nb\nc', 4)).toBe(3);
    });

    it('reads the repo and expands packages/*', () => {
        const files = readSources(['packages/*/src']);
        expect(files.length).toBeGreaterThan(10);
        expect(files.every(f => f.path.startsWith('packages/') && !f.path.includes('\\'))).toBe(true);
    });

    it('reports matches with path and line', () => {
        const matches = findAll([{ path: 'x.ts', text: 'a\n// b()\nb()' }], /\bb\(\)/g, text => stripComments(text));
        expect(matches).toEqual([{ path: 'x.ts', line: 3, text: 'b()' }]);
        expect(() => findAll([], /x/, text => text)).toThrow(/g flag/);
    });
});
