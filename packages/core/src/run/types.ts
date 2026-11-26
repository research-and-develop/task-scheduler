/** Why a run started. */
export type RunTrigger =
    /** Its schedule came due. */
    | 'schedule'
    /** `runOnStart`: once when the scheduler starts (or when added to a running scheduler). */
    | 'startup'
    /** Its parent task (`after`) finished successfully. */
    | 'dependency';

/** How a finished run ended. */
export type RunOutcome =
    /** The action returned (anything except an Error). */
    | 'success'
    /** The action threw, or returned an Error. */
    | 'failure'
    /** The task's `timeout` passed first. */
    | 'timeout'
    /** The scheduler stopped before the run finished. */
    | 'cancelled';

/** A JSON-safe description of an error. */
export interface RunError {
    readonly name: string;
    readonly message: string;
    readonly code?: string;
    readonly stack?: string;
}

/**
 * One run of a task. JSON-safe (dates are ISO strings) so it can be stored or sent anywhere.
 * `run:started` carries it without the finish fields; `run:finished` carries the complete record.
 */
export interface RunRecord {
    readonly id: string;
    readonly task: string;
    readonly trigger: RunTrigger;
    /** The run of the parent task that triggered this one (`trigger: 'dependency'`). */
    readonly parentRunId?: string;
    /** When the run was due. */
    readonly scheduledFor: string;
    readonly startedAt: string;
    readonly finishedAt?: string;
    readonly durationMs?: number;
    readonly outcome?: RunOutcome;
    /** 0 for success; the failure's exit code otherwise (1 unless the error carried one). */
    readonly exitCode?: number;
    readonly error?: RunError;
}

/** A finished parent run as seen by its descendants in `ctx.chain`, including its in-memory result. */
export interface RunSummary {
    readonly id: string;
    readonly task: string;
    readonly startedAt: string;
    readonly finishedAt: string;
    readonly durationMs: number;
    /** What the action returned. Kept in memory only, never stored. */
    readonly result: unknown;
}

/** Filters for `scheduler.history()`. Results are newest first. */
export interface RunQuery {
    readonly task?: string;
    readonly outcome?: RunOutcome;
    /** Default 100. */
    readonly limit?: number;
}
