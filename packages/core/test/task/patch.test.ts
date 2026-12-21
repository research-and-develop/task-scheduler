import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { applyTaskPatch } from '../../src/task/patch.ts';
import type { TaskDefinition } from '../../src/task/types.ts';

const action = () => 1;
const scheduled: TaskDefinition = { name: 'sync', schedule: { every: '5m' }, runOnStart: true, args: { a: 1, b: 2 }, retry: { attempts: 3 }, action };
const dependent: TaskDefinition = { name: 'save', after: 'load', when: 'failed', action };

describe('applyTaskPatch', () => {
    it('undefined or a missing key leaves a key as it is; null clears it', () => {
        expect(applyTaskPatch(scheduled, { retry: undefined, timeout: '30s' }, 'sync')).toEqual({ ...scheduled, timeout: '30s' });
        const cleared = applyTaskPatch(scheduled, { retry: null, runOnStart: null }, 'sync');
        expect('retry' in cleared).toBe(false);
        expect('runOnStart' in cleared).toBe(false);
    });

    it('replaces args whole, never deep-merging', () => {
        expect(applyTaskPatch(scheduled, { args: { c: 3 } }, 'sync').args).toEqual({ c: 3 });
    });

    it('does not change the definition it was given', () => {
        const copy = { ...scheduled };
        applyTaskPatch(scheduled, { schedule: { every: '1m' }, args: null }, 'sync');
        expect(scheduled).toEqual(copy);
    });

    it('switches trigger kind when the old kind is cleared', () => {
        expect(applyTaskPatch(scheduled, { schedule: null, runOnStart: null, after: 'load' }, 'sync')).toMatchObject({ after: 'load' });
        const switched = applyTaskPatch(dependent, { after: null, when: null, schedule: { hours: 9 } }, 'save');
        expect(switched).toMatchObject({ schedule: { hours: 9 } });
        expect('after' in switched || 'when' in switched).toBe(false);
    });

    it('clears catchUp and catchUpWithin to switch to after, and never sets them', () => {
        const catching: TaskDefinition = { name: 'sync', schedule: { every: '5m' }, catchUp: 'once', catchUpWithin: '1h', action };
        const switched = applyTaskPatch(catching, { schedule: null, catchUp: null, catchUpWithin: null, after: 'load' }, 'sync');
        expect('catchUp' in switched || 'catchUpWithin' in switched).toBe(false);
        expect(() => applyTaskPatch(catching, { schedule: null, after: 'load' }, 'sync')).toThrow(/leaves "catchUp"; add catchUp: null/);
    });

    it.each<[TaskDefinition, unknown, RegExp]>([
        [scheduled, { after: 'load' }, /switches "sync" from "schedule" to "after" but leaves "schedule"; add schedule: null to the patch \{"after":"load"\}/],
        [scheduled, { schedule: null, after: 'load' }, /leaves "runOnStart"; add runOnStart: null/],
        [dependent, { schedule: { every: '1h' } }, /switches "save" from "after" to "schedule" but leaves "after"/],
        [dependent, { after: null, schedule: { every: '1h' } }, /leaves "when"; add when: null/],
        [scheduled, 'every 5m', /takes a patch object/],
        [scheduled, null, /takes a patch object/],
        [scheduled, [1], /takes a patch object/],
        [scheduled, { name: 'renamed' }, /a task's name can't change/],
        [scheduled, { schedul: { every: 1 } }, /unknown option "schedul"/],
        [scheduled, { action: null }, /"action" can't be cleared/],
        [scheduled, { catchUp: 'once' }, /"catchUp" acts only at start\(\), so update\(\) can't change it/],
        [scheduled, { catchUpWithin: '1h' }, /"catchUpWithin" acts only at start\(\)/]
    ])('rejects %#: %j', (raw, patch, message) => {
        expect(() => applyTaskPatch(raw, patch, raw.name)).toThrow(message);
        expect(() => applyTaskPatch(raw, patch, raw.name)).toThrow(expect.objectContaining({ code: ErrorCode.INVALID_ARGUMENT, task: raw.name }));
    });
});
