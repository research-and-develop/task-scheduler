/**
 * Naming conventions (docs/development/conventions.md): enum-like values are a `const` object plus a type, never a TS
 * `enum`; no `namespace`; private class state is `#field`, not the `private` keyword.
 */
import { describe, expect, it } from 'vitest';
import { describeMatches, findAll, readSources, stripComments } from './lib/source.ts';

const files = readSources(['packages/*/src', 'packages/*/test', 'scripts']);
const code = (text: string) => stripComments(text, { blank: true });

const RULES = [
    { what: 'TS enum', pattern: /\b(?:const\s+)?enum\s+[A-Za-z_$][\w$]*\s*\{/g, instead: 'a const object plus a type with the same name (see ErrorCode)' },
    { what: 'namespace', pattern: /\b(?:namespace|module)\s+[A-Za-z_$][\w$.]*\s*\{/g, instead: 'a module (one file)' },
    { what: 'private/protected/public modifier', pattern: /^\s*(?:private|protected|public)\s/gm, instead: '#field / #method()' }
] as const;

describe('guard: house syntax', () => {
    it('scans sources, tests and scripts', () => {
        expect(files.length).toBeGreaterThan(30);
    });

    for (const rule of RULES) {
        it(`no ${rule.what}`, () => {
            expect(describeMatches(findAll(files, rule.pattern, code)), `use ${rule.instead}`).toEqual([]);
        });
    }

    it('matches the banned forms only', () => {
        const scan = (text: string) => RULES.flatMap(rule => findAll([{ path: 's.ts', text }], rule.pattern, code));
        expect(scan('enum Color { Red }\nconst enum E { A }\nnamespace N { }\nclass A {\n    private x = 1;\n    protected y() {}\n}')).toHaveLength(5);
        expect(scan("class A {\n    #x = 1;\n    readonly y = 2;\n}\nconst Kind = { A: 'A' } as const;\n// enum X {}\nlog('private x')")).toHaveLength(0);
    });
});
