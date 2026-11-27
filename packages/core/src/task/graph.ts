import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { NormalizedTask } from './types.ts';

/** Names of the tasks this one runs after (none for scheduled tasks). */
export function parentsOf(task: NormalizedTask): readonly string[] {
    return task.trigger.kind === 'after' ? task.trigger.parents : [];
}

/** Tasks that run directly after `name`, in the order they were added. */
export function childrenOf(tasks: Iterable<NormalizedTask>, name: string): NormalizedTask[] {
    return [...tasks].filter(task => parentsOf(task).includes(name));
}

/**
 * The first dependency loop found, as task names following `after` from a task back to itself
 * (`['a', 'b', 'a']`: a runs after b, which runs after a), or null. Depth-first, each task visited once.
 */
export function findCycle(tasks: ReadonlyMap<string, NormalizedTask>): string[] | null {
    const done = new Set<string>();
    const path: string[] = [];
    const visit = (name: string): string[] | null => {
        if (done.has(name)) return null;
        const onPath = path.indexOf(name);
        if (onPath !== -1) return [...path.slice(onPath), name];
        path.push(name);
        const task = tasks.get(name);
        for (const parent of task === undefined ? [] : parentsOf(task)) {
            const cycle = visit(parent);
            if (cycle !== null) return cycle;
        }
        path.pop();
        done.add(name);
        return null;
    };
    for (const name of tasks.keys()) {
        const cycle = visit(name);
        if (cycle !== null) return cycle;
    }
    return null;
}

/**
 * Throws if any task runs after a task that doesn't exist, or if tasks depend on each other in a loop.
 * Pass `only` to check just those tasks (cycles are always checked for the whole graph).
 */
export function validateGraph(tasks: ReadonlyMap<string, NormalizedTask>, only?: Iterable<NormalizedTask>): void {
    for (const task of only ?? tasks.values()) {
        const missing = parentsOf(task).find(parent => !tasks.has(parent));
        if (missing !== undefined) {
            throw new TaskSchedulerError(
                ErrorCode.UNKNOWN_PARENT,
                `task "${task.name}" runs after "${missing}", but there is no task named "${missing}"`,
                { task: task.name }
            );
        }
    }
    const cycle = findCycle(tasks);
    if (cycle !== null) {
        throw new TaskSchedulerError(
            ErrorCode.DEPENDENCY_CYCLE,
            `tasks depend on each other in a loop: ${cycle.join(' → ')}`,
            { task: cycle[0] }
        );
    }
}
