import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { NormalizedTask } from './types.ts';

/** Name of the task this one runs after, if any. */
function parentOf(task: NormalizedTask): string | undefined {
    return task.trigger.kind === 'after' ? task.trigger.parent : undefined;
}

/** Tasks that run directly after `name`, in the order they were added. */
export function childrenOf(tasks: Iterable<NormalizedTask>, name: string): NormalizedTask[] {
    return [...tasks].filter(task => parentOf(task) === name);
}

/** The first dependency loop found, as task names from start back to start (`['a', 'b', 'a']`), or null. */
export function findCycle(tasks: ReadonlyMap<string, NormalizedTask>): string[] | null {
    const checked = new Set<string>();
    for (const start of tasks.keys()) {
        const path: string[] = [];
        const onPath = new Set<string>();
        let current: string | undefined = start;
        while (current !== undefined && !checked.has(current)) {
            if (onPath.has(current)) {
                return [...path.slice(path.indexOf(current)), current];
            }
            onPath.add(current);
            path.push(current);
            const task = tasks.get(current);
            current = task === undefined ? undefined : parentOf(task);
        }
        path.forEach(name => checked.add(name));
    }
    return null;
}

/**
 * Throws if any task runs after a task that doesn't exist, or if tasks depend on each other in a loop.
 * Pass `only` to check just those tasks (cycles are always checked for the whole graph).
 */
export function validateGraph(tasks: ReadonlyMap<string, NormalizedTask>, only?: Iterable<NormalizedTask>): void {
    for (const task of only ?? tasks.values()) {
        const parent = parentOf(task);
        if (parent !== undefined && !tasks.has(parent)) {
            throw new TaskSchedulerError(
                ErrorCode.UNKNOWN_PARENT,
                `task "${task.name}" runs after "${parent}", but there is no task named "${parent}"`,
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
