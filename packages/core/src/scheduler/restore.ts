import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import { parseStoredTask } from '../store/stored-task-read.ts';
import { SCHEDULE_TIMES, type TaskState } from '../task/task-state.ts';
import { matchKeys } from '../task/trigger-key/index.ts';
import type { SchedulerContext } from './context.ts';
import type { TaskRuntime } from './runtime.ts';
import type { StateSaver } from './state-saver.ts';

/**
 * Applies a task's stored entry to its runtime. Returns true if state was restored, false if the task
 * starts fresh: an entry that can't be read (replaced at the next save) or one written by a newer
 * version (left untouched for good), each reported as STORE_INVALID. So are single fields that can't be read;
 * the rest of the entry is then still used.
 */
export function restoreTask(ctx: SchedulerContext, saver: StateSaver, runtime: TaskRuntime, stored: unknown): boolean {
    const name = runtime.task.name;
    const report = (problem: string) =>
        ctx.reportError(new TaskSchedulerError(ErrorCode.STORE_INVALID, `the stored state of task "${name}" ${problem}`, { task: name }));
    const newer = (version: string) => {
        saver.freeze(name);
        report(
            `was written by a newer version of the scheduler (${version}); the task starts fresh, and its stored state is left as it is`
        );
        return false;
    };
    const parsed = parseStoredTask(stored, ctx.options.clock.now());
    if (parsed.kind === 'newer') return newer(`v${parsed.version}`);
    if (parsed.kind === 'invalid') {
        report(`can't be read (${parsed.reason}); the task starts fresh, and its stored state is replaced at the next save`);
        ctx.persist.touch();
        return false;
    }
    const match = matchKeys(parsed.keys, runtime.task.trigger);
    if (match === 'newer') return newer(`trigger key v${parsed.keys.version}`);
    if (parsed.problems.length > 0) report(`has fields this version can't read: ${parsed.problems.join('; ')}`);
    saver.loaded(runtime.task, parsed, match === 'trigger');
    const state: TaskState = { ...parsed.state };
    if (match === 'trigger') {
        for (const field of SCHEDULE_TIMES) delete state[field];
        state.occurrences = 0;
        ctx.log('info', "the task's trigger changed since its state was saved; its schedule counts start over", name);
    } else if (match === 'bounds' && state.coveredUntil !== undefined) {
        // New `from`, `until` or `times`: the counts stay, but nothing before now is missed under the new bounds.
        state.coveredUntil = ctx.options.clock.now();
    }
    clampToNow(ctx, name, state);
    replaceState(runtime.state, state);
    ctx.persist.touch();
    return true;
}

/** A time later than now means the clock went backwards, or the data came from a machine with a wrong clock. */
function clampToNow(ctx: SchedulerContext, name: string, state: TaskState): void {
    const now = ctx.options.clock.now();
    const late: string[] = [];
    for (const field of SCHEDULE_TIMES) {
        const value = state[field];
        if (value !== undefined && value > now) {
            state[field] = now;
            late.push(field);
        }
    }
    if (state.paused !== undefined && state.paused.at > now) {
        state.paused = { ...state.paused, at: now };
        late.push('paused.at');
    }
    if (late.length > 0) {
        ctx.log(
            'warn',
            `stored times are later than now (${late.join(', ')}): the clock went backwards, or the data came from ` +
                'a machine with a different clock; using now instead',
            name
        );
    }
}

function replaceState(target: TaskState, source: TaskState): void {
    for (const key of Object.keys(target)) delete (target as unknown as Record<string, unknown>)[key];
    Object.assign(target, source);
}
