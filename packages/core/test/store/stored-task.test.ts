import { describe, expect, it } from 'vitest';
import { parseStoredTask, toStoredState } from '../../src/store/stored-task.ts';
import type { TaskState } from '../../src/task/task-state.ts';

const record = { id: 'r1', task: 't', trigger: 'schedule', attempt: 1, scheduledFor: 'x', startedAt: 'x', outcome: 'success' };

describe('toStoredState and parseStoredTask', () => {
    it('round-trip every field through JSON', () => {
        const state: TaskState = {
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
        const stored = JSON.parse(JSON.stringify(toStoredState(state, 'key', 'bounds')));
        expect(parseStoredTask(stored)).toEqual({ kind: 'state', trigger: 'key', bounds: 'bounds', state });
    });

    it('ignores fields it does not know', () => {
        const parsed = parseStoredTask({ ...toStoredState({ runCount: 1, occurrences: 0, consecutiveFailures: 0 }, 'k', 'b'), later: true });
        expect(parsed).toEqual({ kind: 'state', trigger: 'k', bounds: 'b', state: { runCount: 1, occurrences: 0, consecutiveFailures: 0 } });
    });

    it('reports an entry written by a newer version', () => {
        expect(parseStoredTask({ v: 2, anything: 1 })).toEqual({ kind: 'newer', version: 2 });
    });

    it.each([
        ['not an object', 'x', 'expected an object'],
        ['an unknown version', { v: 0 }, 'unknown version 0'],
        ['no trigger key', { v: 1, bounds: '' }, 'must be strings'],
        ['a negative count', { v: 1, trigger: '', bounds: '', runCount: -1, occurrences: 0, consecutiveFailures: 0 }, '"runCount"'],
        ['a missing count', { v: 1, trigger: '', bounds: '', runCount: 1, occurrences: 0 }, '"consecutiveFailures"'],
        ['a bad pause', { v: 1, trigger: '', bounds: '', runCount: 0, occurrences: 0, consecutiveFailures: 0, paused: { reason: 'x', at: 1 } }, '"paused"'],
        ['a bad time', { v: 1, trigger: '', bounds: '', runCount: 0, occurrences: 0, consecutiveFailures: 0, openSince: 'soon' }, '"openSince"'],
        ['a bad record', { v: 1, trigger: '', bounds: '', runCount: 0, occurrences: 0, consecutiveFailures: 0, lastRun: { id: 1 } }, '"lastRun"']
    ])('rejects %s', (_case, value, reason) => {
        const parsed = parseStoredTask(value);
        expect(parsed.kind).toBe('invalid');
        expect(parsed.kind === 'invalid' && parsed.reason).toContain(reason);
    });
});
