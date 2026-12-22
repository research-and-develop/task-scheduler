/**
 * Design rules 1 and 5 (AGENTS.md): schedule maths is pure, and time comes from the injected
 * Clock. Reading the real clock, real randomness or real timers is allowed only in each
 * capability's home module. Anywhere else it breaks determinism and the fake clock.
 */
import { describe, expect, it } from 'vitest';
import { describeMatches, findAll, readSources, stripComments } from './lib/source.ts';

const files = readSources(['packages/*/src']);
const code = (text: string) => stripComments(text, { blank: true });

const RULES = [
    {
        what: 'Date.now()',
        pattern: /\bDate\.now\s*\(/g,
        homes: ['packages/core/src/time/clock.ts'],
        instead: 'read time from the injected clock (`clock.now()`)'
    },
    {
        what: 'new Date() without an argument',
        pattern: /\bnew\s+Date\s*\(\s*\)/g,
        homes: ['packages/core/src/schedule/next-run.ts'], // the public nextRun() defaults `after` to now
        instead: 'take the time as a parameter, or `new Date(clock.now())`'
    },
    {
        what: 'Math.random()',
        pattern: /\bMath\.random\s*\(/g,
        homes: ['packages/core/src/time/random.ts'],
        instead: 'use the injected `Random` (`env.random`, `options.random`)'
    },
    {
        what: 'setTimeout / setInterval / clearTimeout / clearInterval',
        pattern: /\b(?:set|clear)(?:Timeout|Interval)\s*\(/g,
        homes: ['packages/core/src/time/long-timer.ts'],
        instead: 'use `clock.setTimer(at, callback)`'
    },
    {
        what: 'setImmediate',
        pattern: /\bsetImmediate\s*\(/g,
        homes: ['packages/core/src/time/fake-clock.ts'], // the fake clock lets async work settle between timers
        instead: 'use the clock'
    },
    {
        what: 'Atomics.wait',
        pattern: /\bAtomics\.wait\b/g,
        homes: ['packages/core/src/time/sleep-sync.ts'], // blocks the thread: only for a synchronous store's short retries
        instead: 'use `clock.setTimer(at, callback)`, or `sleepSync` in a synchronous store'
    },
    {
        what: 'AbortSignal.timeout',
        pattern: /\bAbortSignal\.timeout\b/g,
        homes: [],
        instead: 'a timer from the injected clock that aborts an AbortController (see run/run-task.ts)'
    }
] as const;

describe('guard: no real clock, randomness or timers outside their home module', () => {
    it('scans the package sources', () => {
        expect(files.length).toBeGreaterThan(10);
    });

    for (const rule of RULES) {
        it(`${rule.what}: only in ${rule.homes.join(', ') || 'no file'}`, () => {
            const matches = findAll(files, rule.pattern, code);
            const outside = matches.filter(m => !(rule.homes as readonly string[]).includes(m.path));
            expect(describeMatches(outside), `${rule.what} found; ${rule.instead}`).toEqual([]);
            for (const home of rule.homes) {
                expect(matches.some(m => m.path === home), `${home} no longer uses ${rule.what}; remove it from the homes list`).toBe(true);
            }
        });
    }

    it('matches real code but not comments or strings', () => {
        const sample = [{ path: 's.ts', text: "const t = Date.now(); // Date.now() here\nlog('Date.now()');" }];
        expect(findAll(sample, /\bDate\.now\s*\(/g, code)).toHaveLength(1);
    });
});
