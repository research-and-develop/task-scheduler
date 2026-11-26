import type { ActionOutcome } from '../run/outcome.ts';
import type { ActionContext, NormalizedTask } from '../task/types.ts';

export interface ExecutionRequest {
    readonly task: NormalizedTask;
    readonly context: ActionContext;
}

/**
 * Runs a task's work and reports how it ended. Must never throw or reject.
 * In-process is the only kind for now; worker-thread and child-process executors plug in here later.
 */
export interface Executor {
    execute(request: ExecutionRequest): Promise<ActionOutcome>;
}
