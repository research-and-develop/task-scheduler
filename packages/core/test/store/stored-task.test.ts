import { describe, expect, it } from 'vitest';
import { parseStoredTask, type StoredTaskState } from '../../src/store/stored-task-read.ts';
import { toStoredState } from '../../src/store/stored-task.ts';
import type { TaskState } from '../../src/task/task-state.ts';

const NOW = 1_000_000;
const record = { id: 'r1', task: 't', trigger: 'schedule', attempt: 1, scheduledFor: 'x', startedAt: 'x', outcome: 'success' };
const keys = { version: 1, trigger: 'every;ms=1', bounds: 'bounds' };
const full: TaskState = {
    paused: { reason: 'failures', at: 5 },
    runCount: 3,
    occurrences: 2,
    consecutiveFailures: 1,
    lastScheduledFor: 10,
    coveredUntil: 11,
    openSince: 12,
    catchUpTried: 13,
    lastRun: record as never,
    lastSuccess: record as never,
    lastFailure: { ...record, outcome: 'failure' } as never
};
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
const stored = (extra: Record<string, unknown> = {}) => ({ ...json(toStoredState(full, keys)), ...extra });
const parse = (value: unknown): StoredTaskState => {
    const parsed = parseStoredTask(value, NOW);
    if (parsed.kind !== 'state') throw new Error(`expected a state, got ${JSON.stringify(parsed)}`);
    return parsed;
};
/** What the next save writes for a restored task whose state is `change`d since. */
const saved = (parsed: StoredTaskState, change: Partial<TaskState> = {}) =>
    json(toStoredState({ ...parsed.state, ...change }, parsed.keys, parsed.kept));

describe('stored task state', () => {
    it('round-trips every field through JSON', () => {
        expect(parse(stored())).toMatchObject({ keys, state: full, problems: [], scheduleLost: false });
        expect(stored()).toMatchObject({ v: 1, keyVersion: 1, trigger: 'every;ms=1', bounds: 'bounds', runCount: 3 });
    });

    it('gives the same text whatever order the state got its fields in', () => {
        const reversed = Object.fromEntries(Object.entries(full).reverse()) as unknown as TaskState;
        expect(JSON.stringify(toStoredState(reversed, keys))).toBe(JSON.stringify(toStoredState(full, keys)));
    });

    it('writes back fields it does not know, also one named __proto__', () => {
        const text = JSON.stringify(stored({ later: { a: 1 } })).replace(/}$/, ',"__proto__":{"b":2}}');
        const parsed = parse(JSON.parse(text));
        expect(parsed.state).toEqual(full);
        expect(JSON.stringify(toStoredState(parsed.state, parsed.keys, parsed.kept))).toBe(text);
    });

    it('reports an entry written by a newer version', () => {
        expect(parseStoredTask({ v: 2, anything: 1 }, NOW)).toEqual({ kind: 'newer', version: 2 });
    });

    it.each([['missing', undefined], ['zero', 0], ['text', '1']])('has no key version when keyVersion is %s', (_case, keyVersion) => {
        expect(parse(stored({ keyVersion })).keys).toEqual({ trigger: 'every;ms=1', bounds: 'bounds' });
    });

    it.each([
        ['not an object', 'x', 'expected an object'],
        ['an unknown version', { v: 0 }, 'unknown version 0'],
        ['no trigger key', { v: 1, bounds: '' }, 'must be strings'],
        ['a negative count', stored({ runCount: -1 }), '"runCount" must be a whole number of at least 0, got -1'],
        ['a missing count', stored({ consecutiveFailures: undefined }), '"consecutiveFailures"']
    ])('rejects %s', (_case, value, reason) => {
        const parsed = parseStoredTask(value, NOW);
        expect(parsed.kind).toBe('invalid');
        expect(parsed.kind === 'invalid' && parsed.reason).toContain(reason);
    });
});

describe('stored task state: fields that cannot be read', () => {
    it('keeps the task paused for an unknown reason, and the stored pause until it changes', () => {
        const paused = { reason: 'maintenance', at: 7, by: 'ops' };
        const parsed = parse(stored({ paused }));
        expect(parsed.state.paused).toEqual({ reason: 'user', at: 7 });
        expect(parsed.problems).toEqual([expect.stringContaining('"paused" is {"reason":"maintenance","at":7,"by":"ops"}: the task stays paused')]);
        expect(saved(parsed, { runCount: 9 })).toMatchObject({ paused, runCount: 9 });
        expect(saved(parsed, { paused: { reason: 'user', at: 8 } }).paused).toEqual({ reason: 'user', at: 8 });
        const { paused: _resumed, ...state } = parsed.state;
        expect(json(toStoredState(state, keys, parsed.kept))).not.toHaveProperty('paused');
    });

    it.each([['no time', { reason: 'user' }], ['a time no Date can hold', { reason: 'user', at: 1e300 }], ['null', null]])(
        'keeps the task paused, since now, for a pause with %s',
        (_case, paused) => {
            const parsed = parse(stored({ paused }));
            expect(parsed.state.paused).toEqual({ reason: 'user', at: NOW });
            expect(saved(parsed).paused).toEqual(paused);
        }
    );

    it('keeps extra fields of a pause it can read', () => {
        const paused = { reason: 'user', at: 7, by: 'ops' };
        const parsed = parse(stored({ paused }));
        expect(parsed.problems).toEqual([]);
        expect(saved(parsed).paused).toEqual(paused);
    });

    it.each(['lastScheduledFor', 'coveredUntil', 'openSince', 'catchUpTried'])('starts the schedule counts over for a bad %s', field => {
        const parsed = parse(stored({ [field]: 'soon', later: true }));
        const { runCount, consecutiveFailures, paused, lastRun, lastSuccess, lastFailure } = full;
        expect(parsed.state).toEqual({ runCount, occurrences: 0, consecutiveFailures, paused, lastRun, lastSuccess, lastFailure });
        expect(parsed.scheduleLost).toBe(true);
        expect(parsed.problems).toEqual([`"${field}" is "soon", not a time in epoch ms: its schedule counts start over`]);
        expect(saved(parsed)).not.toHaveProperty('later');
    });

    it('leaves out a run record it cannot read, and keeps it stored until a new run', () => {
        const parsed = parse(stored({ lastRun: { id: 1 } }));
        expect(parsed.state).not.toHaveProperty('lastRun');
        expect(parsed.problems).toEqual([expect.stringContaining('"lastRun" isn\'t a run record')]);
        expect(saved(parsed).lastRun).toEqual({ id: 1 });
        expect(saved(parsed, { lastRun: record as never }).lastRun).toEqual(record);
    });

    it('reads a run record with an outcome it does not know', () => {
        const lastRun = { id: 'r', task: 't', startedAt: 'x', outcome: 'lost' };
        const parsed = parse(stored({ lastRun }));
        expect(parsed.problems).toEqual([]);
        expect(parsed.state.lastRun).toEqual(lastRun);
    });
});
