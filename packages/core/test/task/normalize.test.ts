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
            trigger: { kind: 'schedule', schedule: { kind: 'interval', everyMs: 300_000 }, runOnStart: true }
        });
        expect(Object.isFrozen(task)).toBe(true);
    });

    it('normalizes a dependent task', () => {
        expect(normalizeTask({ name: 'save', after: 'fetch-rates', action })).toMatchObject({
            trigger: { kind: 'after', parent: 'fetch-rates' }
        });
    });

    it('defaults runOnStart to false and leaves optional fields out', () => {
        const task = normalizeTask({ name: 'a', action, schedule: { hours: 9 } });
        expect(task.trigger).toMatchObject({ runOnStart: false });
        expect(task).not.toHaveProperty('group');
        expect(task).not.toHaveProperty('timeoutMs');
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
        [{ name: 'a', action, after: 'not valid!' }, /"after" must be the name/],
        [{ name: 'a', action, schedule: { every: 1 }, runOnStart: 'yes' }, /"runOnStart" must be true or false/],
        [{ name: 'a', action, schedule: { every: 1 }, timeout: 'soon' }, /timeout/],
        [{ name: 'a', action, schedule: { every: 1 }, timeout: 0 }, /at least 1 millisecond/],
        [{ name: 'a', action, schedule: { every: 1 }, color: 'red' }, /unknown option "color"/]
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
});
