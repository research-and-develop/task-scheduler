import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import { childrenOf } from '../task/graph.ts';
import type { NormalizedTask, TaskDefinition } from '../task/types.ts';
import { createRuntime, type TaskRuntime } from './runtime.ts';

/**
 * Holds every task by name, in the order added: its runtime, its normalized definition (for graph checks),
 * and the definition as it was given, which `update()` merges patches onto.
 */
export class TaskRegistry {
    readonly #runtimes = new Map<string, TaskRuntime>();
    readonly #tasks = new Map<string, NormalizedTask>();
    readonly #raw = new Map<string, Readonly<TaskDefinition>>();

    add(task: NormalizedTask, raw: TaskDefinition): TaskRuntime {
        if (this.#runtimes.has(task.name)) {
            throw new TaskSchedulerError(ErrorCode.DUPLICATE_TASK, `a task named "${task.name}" already exists`, {
                task: task.name
            });
        }
        const runtime = createRuntime(task);
        this.#runtimes.set(task.name, runtime);
        this.#tasks.set(task.name, task);
        this.#raw.set(task.name, Object.freeze({ ...raw }));
        return runtime;
    }

    /** The definition as it was given (a frozen shallow copy), for merging `update()` patches. */
    raw(name: string): Readonly<TaskDefinition> {
        this.require(name);
        return this.#raw.get(name) as Readonly<TaskDefinition>;
    }

    get(name: string): TaskRuntime | undefined {
        return this.#runtimes.get(name);
    }

    /** Like `get`, but throws UNKNOWN_TASK. */
    require(name: string): TaskRuntime {
        const runtime = this.#runtimes.get(name);
        if (runtime === undefined) {
            throw new TaskSchedulerError(ErrorCode.UNKNOWN_TASK, `there is no task named ${JSON.stringify(name)}`, {
                task: String(name)
            });
        }
        return runtime;
    }

    /**
     * Swaps a task's definition in place, keeping its runtime state. The definitions used for graph
     * checks change in the same step, so `children()` and `remove()` never see a stale graph.
     */
    replace(task: NormalizedTask, raw: TaskDefinition): TaskRuntime {
        const runtime = this.require(task.name);
        runtime.task = task;
        this.#tasks.set(task.name, task);
        this.#raw.set(task.name, Object.freeze({ ...raw }));
        return runtime;
    }

    remove(name: string): void {
        this.#runtimes.delete(name);
        this.#tasks.delete(name);
        this.#raw.delete(name);
    }

    all(): TaskRuntime[] {
        return [...this.#runtimes.values()];
    }

    /** Normalized definitions by name, for graph checks. */
    definitions(): ReadonlyMap<string, NormalizedTask> {
        return this.#tasks;
    }

    /** Tasks that run directly after `name`. */
    children(name: string): TaskRuntime[] {
        return childrenOf(this.#tasks.values(), name).map(task => this.#runtimes.get(task.name) as TaskRuntime);
    }
}
