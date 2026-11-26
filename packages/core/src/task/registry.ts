import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { RunRecord } from '../run/types.ts';
import type { Timer } from '../time/clock.ts';
import { childrenOf } from './graph.ts';
import type { NormalizedTask, TaskSnapshot, TaskStatus } from './types.ts';

/** The scheduler's mutable bookkeeping for one task. Never handed out; `snapshot()` is the public view. */
export interface TaskRuntime {
    readonly task: NormalizedTask;
    status: TaskStatus;
    runCount: number;
    /** When the pending timer fires. */
    nextRunAt?: number;
    timer?: Timer;
    /** `scheduledFor` of the most recent scheduled run: the planner's cursor. */
    lastScheduledFor?: number;
    lastRun?: RunRecord;
    /** Start times of recent runs, for the runaway guard. */
    recentStarts: number[];
}

/** Holds every task by name, in the order added. */
export class TaskRegistry {
    readonly #runtimes = new Map<string, TaskRuntime>();
    readonly #tasks = new Map<string, NormalizedTask>();

    add(task: NormalizedTask): TaskRuntime {
        if (this.#runtimes.has(task.name)) {
            throw new TaskSchedulerError(ErrorCode.DUPLICATE_TASK, `a task named "${task.name}" already exists`, {
                task: task.name
            });
        }
        const runtime: TaskRuntime = { task, status: 'idle', runCount: 0, recentStarts: [] };
        this.#runtimes.set(task.name, runtime);
        this.#tasks.set(task.name, task);
        return runtime;
    }

    get(name: string): TaskRuntime | undefined {
        return this.#runtimes.get(name);
    }

    all(): TaskRuntime[] {
        return [...this.#runtimes.values()];
    }

    /** Normalized definitions by name, for graph checks. */
    definitions(): ReadonlyMap<string, NormalizedTask> {
        return this.#tasks;
    }

    children(name: string): TaskRuntime[] {
        return childrenOf(this.#tasks.values(), name).map(task => this.#runtimes.get(task.name) as TaskRuntime);
    }
}

export function snapshot(runtime: TaskRuntime): TaskSnapshot {
    const { task } = runtime;
    return Object.freeze({
        name: task.name,
        ...(task.group === undefined ? {} : { group: task.group }),
        trigger: task.trigger,
        status: runtime.status,
        runCount: runtime.runCount,
        ...(runtime.nextRunAt === undefined ? {} : { nextRunAt: new Date(runtime.nextRunAt) }),
        ...(runtime.lastRun === undefined ? {} : { lastRun: runtime.lastRun })
    });
}
