/**
 * Workspace rule (AGENTS.md, docs/development/workspace.md): packages other than core use core only through its public entry points, the
 * way an installed copy would. `check-packages.ts` checks the build output; this checks the sources and
 * tests, so a deep import (`../../core/src/...`, `@research-and-develop/task-scheduler/dist/...`) fails before
 * a build.
 */
import { posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readSources, stripComments } from './lib/source.ts';

/** Core's public entry points. Tests may also use `/testing`. */
const CORE = '@research-and-develop/task-scheduler';
const CORE_ENTRY_POINTS = new Set([CORE]);
const CORE_TEST_ENTRY_POINTS = new Set([CORE, `${CORE}/testing`]);
/** Test tools, allowed in tests only. */
const TEST_TOOLS = new Set(['vitest']);

const files = readSources(['packages/*/src', 'packages/*/test']).filter(file => !file.path.startsWith('packages/core/'));

/** `import … from '…'` and `export … from '…'` at the start of a line (possibly over several lines), `import '…'`, `import('…')`. */
const SPECIFIER = /^\s*(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm;

function violations(file: { path: string; text: string }): string[] {
    const [, pkg = '', folder = ''] = /^packages\/([^/]+)\/([^/]+)\//.exec(file.path) ?? [];
    const isTest = folder === 'test';
    const code = stripComments(file.text);
    return [...code.matchAll(SPECIFIER)].flatMap(match => {
        const specifier = match[1] ?? match[2] ?? match[3] ?? '';
        if (specifier.startsWith('node:')) return [];
        if (specifier.startsWith('./') || specifier.startsWith('../')) {
            const target = posix.normalize(posix.join(posix.dirname(file.path), specifier));
            return target.startsWith(`packages/${pkg}/`)
                ? []
                : [`${file.path}: imports ${specifier}, outside its package; import "${CORE}" (or "/testing" in tests) instead`];
        }
        const allowed = isTest ? CORE_TEST_ENTRY_POINTS.has(specifier) || TEST_TOOLS.has(specifier) : CORE_ENTRY_POINTS.has(specifier);
        return allowed ? [] : [`${file.path}: imports "${specifier}"; use only node:*, its own files and "${CORE}"${isTest ? ' or its /testing entry' : ''}`];
    });
}

describe('guard: packages use core only through its public entry points', () => {
    it('scans the packages besides core', () => {
        expect(files.some(file => file.path.startsWith('packages/store-sqlite/src/'))).toBe(true);
    });

    it('finds no deep or third-party imports', () => {
        expect(files.flatMap(violations)).toEqual([]);
    });

    it('flags imports into core files, dist paths, /testing in sources and third-party packages', () => {
        const check = (path: string, text: string) => violations({ path, text });
        expect(check('packages/x/src/a.ts', "import { y } from '../../core/src/store/lease.ts';")).toHaveLength(1);
        expect(check('packages/x/src/a.ts', `import { y } from '${CORE}/dist/store/lease.js';`)).toHaveLength(1);
        expect(check('packages/x/src/a.ts', `import { y } from '${CORE}/testing';`)).toHaveLength(1);
        expect(check('packages/x/src/a.ts', "import Database from 'better-sqlite3';")).toHaveLength(1);
        expect(check('packages/x/src/a.ts', "import { y } from 'vitest';")).toHaveLength(1);
        expect(check('packages/x/test/a.test.ts', `import { y } from '${CORE}/testing';\nimport { it } from 'vitest';`)).toHaveLength(0);
        expect(check('packages/x/src/a.ts', `import { y } from '${CORE}';\nimport { z } from './z.ts';\nimport { w } from 'node:sqlite';`)).toHaveLength(0);
        expect(check('packages/x/test/a.test.ts', "import { S } from '../src/index.ts';")).toHaveLength(0);
        expect(check('packages/x/src/a.ts', "import {\n    a,\n    b\n} from 'left-pad';")).toHaveLength(1);
        expect(check('packages/x/src/a.ts', "const m = await import('left-pad');\nimport 'polyfill';")).toHaveLength(2);
        expect(check('packages/x/src/a.ts', "run('read runs from', db => x);")).toHaveLength(0);
    });
});
