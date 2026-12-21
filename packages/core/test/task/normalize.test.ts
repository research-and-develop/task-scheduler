import { describe, expect, it } from 'vitest';
import { ErrorCode, ScheduleError, TaskSchedulerError } from '../../src/errors.ts';
import { normalizeTask } from '../../src/task/normalize.ts';
import type { TaskDefinition } from '../../src/task/types.ts';

const action = () => 'ok';

const rejects = (definition: unknown, message: RegExp, code: string = ErrorCode.INVALID_TASK) => {
    try {
        normalizeTask(definition as TaskDefinition);
        expect.unreachable();
    } catch (error) {
        expect(error).toBeInstanceOf(TaskSchedulerError);
        expect(error).toMatchObject({ code });
        expect((error as Error).message).toMatch(message);
    }
};

describe('normalizeTask', () => {
    it('normalizes a scheduled task', () => {
        const task = normalizeTask({
            name: 'fetch-rates',
            action,
            args: { limit: 5 },
            group: 'rates',
            timeout: '30s',
            schedule: { every: '5m' },
            runOnStart: true
        });
        expect(task).toEqual({
            name: 'fetch-rates',
            action,
            args: { limit: 5 },
            group: 'rates',
            timeoutMs: 30_000,
            overlap: 'skip',
            trigger: { kind: 'schedule', schedule: { kind: 'interval', everyMs: 300_000 }, runOnStart: true }
        });
        expect(Object.isFrozen(task)).toBe(true);
    });

    it('normalizes a dependent task', () => {
        expect(normalizeTask({ name: 'save', after: 'fetch-rates', action })).toMatchObject({
            trigger: { kind: 'after', parents: ['fetch-rates'], fanIn: false }
        });
    });

    it('normalizes fan-in: a list of parents', () => {
        const task = normalizeTask({ name: 'report', after: ['rates', 'prices'], action });
        expect(task.trigger).toEqual({ kind: 'after', parents: ['rates', 'prices'], when: 'succeeded', fanIn: true });
        expect(task.trigger.kind === 'after' && Object.isFrozen(task.trigger.parents)).toBe(true);
        // A one-element list is still fan-in: ctx.input is a record
        expect(normalizeTask({ name: 'r', after: ['rates'], action }).trigger).toMatchObject({ fanIn: true });
    });

    it('normalizes when and pauseAfterFailures', () => {
        expect(normalizeTask({ name: 'alert', after: 'load', when: 'failed', action }).trigger).toMatchObject({ when: 'failed' });
        expect(normalizeTask({ name: 'log', after: ['a', 'b'], when: 'finished', action }).trigger).toMatchObject({ when: 'finished' });
        expect(normalizeTask({ name: 'sync', schedule: { every: 1 }, pauseAfterFailures: 5, action })).toMatchObject({ pauseAfterFailures: 5 });
        expect(normalizeTask({ name: 'child', after: 'x', pauseAfterFailures: 1, action })).toMatchObject({ pauseAfterFailures: 1 });
        expect('pauseAfterFailures' in normalizeTask({ name: 'n', schedule: { every: 1 }, action })).toBe(false);
    });

    it('normalizes retry and overlap', () => {
        const task = normalizeTask({ name: 'a', action, schedule: { every: 1 }, retry: { attempts: 3, delay: '10s' }, overlap: 'queue' });
        expect(task.retry).toEqual({ attempts: 3, delayMs: 10_000, backoff: 'exponential', maxDelayMs: 3_600_000, jitter: false });
        expect(task.overlap).toBe('queue');
    });

    it('defaults runOnStart to false and leaves optional fields out', () => {
        const task = normalizeTask({ name: 'a', action, schedule: { hours: 9 } });
        expect(task.trigger).toMatchObject({ runOnStart: false });
        expect(task).not.toHaveProperty('group');
        expect(task).not.toHaveProperty('timeoutMs');
        expect(task).not.toHaveProperty('retry');
        expect(task.overlap).toBe('skip');
    });

    it.each([
        [null, /must be an object/],
        [{ action, schedule: { every: 1 } }, /task name must be/],
        [{ name: 'has space', action, schedule: { every: 1 } }, /task name must be/],
        [{ name: 'A'.repeat(81), action, schedule: { every: 1 } }, /task name must be/],
        [{ name: 'a', schedule: { every: 1 } }, /"action" must be a function/],
        [{ name: 'a', action, schedule: { every: 1 }, group: 5 }, /"group" must be a string/],
        [{ name: 'a', action }, /give a "schedule" to run on, or "after"/],
        [{ name: 'a', action, schedule: { every: 1 }, after: 'b' }, /either "schedule" or "after", not both/],
        [{ name: 'a', action, after: 'b', runOnStart: true }, /"runOnStart" only applies/],
        [{ name: 'a', action, after: 'a' }, /can't run after itself/],
        [{ name: 'a', action, after: 'not valid!' }, /"after" must name other tasks/],
        [{ name: 'a', action, after: [] }, /"after" must name at least one task/],
        [{ name: 'a', action, after: ['b', 'a'] }, /can't run after itself/],
        [{ name: 'a', action, after: ['b', 'b'] }, /lists a task twice/],
        [{ name: 'a', action, after: ['b', 7] }, /"after" must name other tasks, got 7/],
        [{ name: 'a', action, schedule: { every: 1 }, overlap: 'merge' }, /"overlap" must be one of "skip", "queue", "allow"/],
        [{ name: 'a', action, schedule: { every: 1 }, retry: 3 }, /"retry" must be an object/],
        [{ name: 'a', action, schedule: { every: 1 }, runOnStart: 'yes' }, /"runOnStart" must be true or false/],
        [{ name: 'a', action, schedule: { every: 1 }, timeout: 'soon' }, /timeout/],
        [{ name: 'a', action, schedule: { every: 1 }, timeout: 0 }, /at least 1 millisecond/],
        [{ name: 'a', action, schedule: { every: 1 }, color: 'red' }, /unknown option "color"/],
        [{ name: 'a', action, schedule: { every: 1 }, when: 'failed' }, /"when" only applies to tasks with "after"/],
        [{ name: 'a', action, after: 'b', when: 'failure' }, /"when" must be one of "succeeded", "failed", "finished", got "failure"/],
        [{ name: 'a', action, schedule: { every: 1 }, pauseAfterFailures: 0 }, /"pauseAfterFailures" must be a whole number from 1 to 1000, got 0/],
        [{ name: 'a', action, schedule: { every: 1 }, pauseAfterFailures: 1001 }, /got 1001/],
        [{ name: 'a', action, schedule: { every: 1 }, pauseAfterFailures: 2.5 }, /got 2.5/],
        [{ name: 'a', action, after: 'b', pauseAfterFailures: '3' }, /got "3"/]
    ])('rejects %j', (definition, message) => {
        rejects(definition, message);
    });

    it.each([
        ['runAt', 'schedule'],
        ['immediate', 'runOnStart'],
        ['dependsOn', 'after'],
        ['actionArgs', 'args'],
        ['timeoutMs', 'timeout']
    ])('points old option "%s" to "%s"', (oldKey, newKey) => {
        rejects({ name: 'a', action, schedule: { every: 1 }, [oldKey]: 1 }, new RegExp(`"${oldKey}" was renamed to "${newKey}"`));
    });

    it('lets schedule errors through with their path', () => {
        expect(() => normalizeTask({ name: 'a', action, schedule: { hours: 'x' } })).toThrow(ScheduleError);
        expect(() => normalizeTask({ name: 'a', action, schedule: { hours: 'x' } })).toThrow(/schedule\.hours/);
    });

    it('tags errors with the task name', () => {
        try {
            normalizeTask({ name: 'my-task', action: 'nope' } as never);
        } catch (error) {
            expect(error).toMatchObject({ task: 'my-task' });
        }
    });

    it('keeps catchUp and catchUpWithin only when given, on scheduled tasks', () => {
        expect(normalizeTask({ name: 'x', schedule: { hours: 3 }, action }).catchUp).toBeUndefined();
        expect(normalizeTask({ name: 'x', schedule: { hours: 3 }, catchUp: 'skip', action })).toMatchObject({ catchUp: 'skip' });
        expect(normalizeTask({ name: 'x', schedule: { hours: 3 }, catchUp: 'once', catchUpWithin: '6h', action })).toMatchObject({
            catchUp: 'once',
            catchUpWithinMs: 6 * 3_600_000
        });
    });

    it.each<[unknown, RegExp]>([
        [{ name: 'x', after: 'a', catchUp: 'once', action }, /"catchUp" only applies to tasks with a "schedule"/],
        [{ name: 'x', after: 'a', catchUpWithin: '1h', action }, /"catchUpWithin" only applies to tasks with a "schedule"/],
        [{ name: 'x', schedule: { hours: 3 }, catchUp: 'all', action }, /"catchUp" must be one of "skip", "once", got "all"/],
        [{ name: 'x', schedule: { hours: 3 }, catchUpWithin: '1h', action }, /"catchUpWithin" limits what catchUp: "once" makes up/],
        [{ name: 'x', schedule: { hours: 3 }, catchUp: 'skip', catchUpWithin: '1h', action }, /add catchUp: "once"/],
        [{ name: 'x', schedule: { hours: 3 }, catchUp: 'once', catchUpWithin: 'soon', action }, /catchUpWithin/],
        [{ name: 'x', schedule: { hours: 3 }, catchUp: 'once', catchUpWithin: 0, action }, /at least 1 millisecond/]
    ])('rejects catch-up options %#', (definition, message) => rejects(definition, message));
});
