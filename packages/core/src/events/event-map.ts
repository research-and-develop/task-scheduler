import type { LogEntry } from '../log/logger.ts';
import type { RunRecord } from '../run/types.ts';
import type { TaskSnapshot } from '../task/types.ts';

/** Every event a scheduler emits, with its listener arguments. */
export interface SchedulerEventMap {
    'scheduler:started': [];
    'scheduler:stopping': [];
    'scheduler:stopped': [];
    /**
     * A problem outside any run: a schedule that can't produce a next time, a store or logger
     * that failed, a throwing event listener. The scheduler keeps going.
     */
    'scheduler:error': [error: Error];
    'task:added': [task: TaskSnapshot];
    /** A task's next run was planned. */
    'task:scheduled': [event: { readonly task: string; readonly at: Date }];
    'run:started': [run: RunRecord];
    /** A run ended; check `run.outcome`. */
    'run:finished': [run: RunRecord];
    /** A run that would have started didn't. */
    'run:skipped': [event: { readonly task: string; readonly reason: 'overlap' | 'parent-failed'; readonly parentRunId: string }];
    /** An action called `ctx.log()`. */
    'run:log': [event: { readonly task: string; readonly runId: string; readonly entry: LogEntry }];
}

export type SchedulerEvent = keyof SchedulerEventMap;
