/**
 * Design rule 9 (AGENTS.md): areas of packages/core/src import downward only.
 *   3 scheduler
 *   2 run, task, execute, events, store   (share types with each other)
 *   1 schedule, log
 *   0 time, util, errors                  (util imports nothing)
 * `index.ts` and `testing.ts` are entry points and may import anything.
 * A new area must be given a layer here before it can be used.
 */
import { describe, expect, it } from 'vitest';
import { posix } from 'node:path';
import { readSources, stripComments } from './lib/source.ts';

const SRC = 'packages/core/src/';
const ENTRY_POINTS = new Set(['index', 'testing']);
const LAYERS: Readonly<Record<string, number>> = {
    scheduler: 3,
    run: 2,
    task: 2,
    execute: 2,
    events: 2,
    store: 2,
    schedule: 1,
    log: 1,
    time: 0,
    util: 0,
    errors: 0
};
/** Areas that import nothing from other areas. */
const LEAVES = new Set(['util', 'log']);

const files = readSources(['packages/core/src']);

/** `schedule` for `packages/core/src/schedule/x.ts`, `errors` for `packages/core/src/errors.ts`. */
function areaOf(path: string): string {
    const rest = path.slice(SRC.length);
    return rest.includes('/') ? (rest.split('/')[0] ?? '') : rest.replace(/\.ts$/, '');
}

const IMPORT = /\b(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g;

function relativeImports(path: string, text: string): string[] {
    const code = stripComments(text);
    return [...code.matchAll(IMPORT)].map(match => posix.normalize(posix.join(posix.dirname(path), match[1] ?? '')));
}

function violations(file: { path: string; text: string }): string[] {
    const from = areaOf(file.path);
    if (ENTRY_POINTS.has(from)) return [];
    const fromLayer = LAYERS[from];
    if (fromLayer === undefined) return [`${file.path}: area "${from}" has no layer in import-layers.test.ts`];
    return relativeImports(file.path, file.text).flatMap(target => {
        const to = areaOf(target);
        if (to === from) return [];
        const toLayer = LAYERS[to];
        const allowed =
            toLayer !== undefined && !ENTRY_POINTS.has(to) && !LEAVES.has(from) && (toLayer < fromLayer || (toLayer === fromLayer && fromLayer !== 1));
        return allowed ? [] : [`${file.path}: ${from} (layer ${fromLayer}) imports ${target} (${to}, layer ${toLayer ?? '?'})`];
    });
}

describe('guard: core areas import downward only', () => {
    it('scans core and every area has a layer', () => {
        expect(files.length).toBeGreaterThan(10);
        const areas = new Set(files.map(f => areaOf(f.path)).filter(area => !ENTRY_POINTS.has(area)));
        expect([...areas].filter(area => LAYERS[area] === undefined), 'give the new area a layer').toEqual([]);
        expect(Object.keys(LAYERS).filter(area => !areas.has(area)), 'remove areas that no longer exist').toEqual([]);
    });

    it('finds no upward or sideways imports', () => {
        expect(files.flatMap(violations)).toEqual([]);
    });

    it('flags upward imports, imports from leaves and from entry points', () => {
        const check = (path: string, text: string) => violations({ path: SRC + path, text });
        expect(check('time/clock.ts', "import { x } from '../scheduler/planner.ts';")).toHaveLength(1);
        expect(check('util/invariant.ts', "import { x } from '../errors.ts';")).toHaveLength(1);
        expect(check('schedule/parse.ts', "import type { LogEntry } from '../log/logger.ts';")).toHaveLength(1);
        expect(check('run/run-task.ts', "import { createScheduler } from '../index.ts';")).toHaveLength(1);
        expect(check('run/run-task.ts', "import type { X } from '../task/types.ts';\nimport { y } from './chain.ts';")).toHaveLength(0);
        expect(check('scheduler/planner.ts', "// import { z } from '../index.ts';\nimport { a } from '../time/clock.ts';")).toHaveLength(0);
    });
});
