import { ErrorCode, TaskSchedulerError } from '../errors.ts';

/** A task's state as JSON text. INVALID_ARGUMENT, naming the task, for one JSON can't hold (a cycle, a BigInt). */
export function encodeState(task: string, state: unknown): string {
    try {
        return JSON.stringify(state);
    } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        throw new TaskSchedulerError(ErrorCode.INVALID_ARGUMENT, `the state of task "${task}" can't be saved as JSON: ${why}`, { task, cause: error });
    }
}
