/** Why a run started. Every list of triggers derives from this object, so a new one can't be missed. */
export const RunTrigger = {
    /** Its schedule came due. */
    SCHEDULE: 'schedule',
    /** `runOnStart`: once when the scheduler starts (or when added to a running scheduler). */
    STARTUP: 'startup',
    /** Its parent task (`after`) finished as its `when` asks (by default: succeeded; with several parents, all of them). */
    DEPENDENCY: 'dependency',
    /** `scheduler.trigger(name)`. */
    MANUAL: 'manual',
    /** `catchUp: 'once'`: at start, making up runs missed while the scheduler wasn't running. */
    CATCH_UP: 'catch-up'
} as const;

/** Why a run started: `'schedule'`, `'startup'`, `'dependency'`, `'manual'` or `'catch-up'`. */
export type RunTrigger = (typeof RunTrigger)[keyof typeof RunTrigger];

/** How a finished run ended. Later versions may add values, so give a `switch` over it a default. */
export type RunOutcome =
    /** The action returned (anything except an Error). */
    | 'success'
    /** The action threw, or returned an Error. */
    | 'failure'
    /** The task's `timeout` passed first. */
    | 'timeout'
    /** The scheduler stopped before the run finished, or `cancel(runId)` was called. */
    | 'cancelled';

/**
 * A JSON-safe description of an error. Stores are given at most 2,048 characters of `message` and 8,192 of
 * `stack` (cut ones end in `…`); events carry them in full.
 */
export interface RunError {
    readonly name: string;
    readonly message: string;
    readonly code?: string;
    readonly stack?: string;
    /**
     * Present (and false) when the error carried `retryable: false`, such as `new TaskFailure(msg, { retryable: false })`.
     * Such a run isn't retried. Retries are decided from this record, never from the live error.
     */
    readonly retryable?: false;
}

/**
 * One run of a task. JSON-safe (dates are ISO strings) so it can be stored or sent anywhere.
 * `run:started` carries it without the finish fields; `run:finished` carries the complete record. Later versions
 * only ever add optional fields, so a stored record stays readable.
 */
export interface RunRecord {
    readonly id: string;
    readonly task: string;
    readonly trigger: RunTrigger;
    /** 1 for the first try; retries count up from there. Every attempt is its own record. */
    readonly attempt: number;
    /** The parent runs that triggered this one (`trigger: 'dependency'`), in the order of the task's `after`. */
    readonly parentRunIds?: readonly string[];
    /** When the run (or this retry) was due. */
    readonly scheduledFor: string;
    readonly startedAt: string;
    readonly finishedAt?: string;
    readonly durationMs?: number;
    readonly outcome?: RunOutcome;
    /** 0 for success; the failure's exit code otherwise (1 unless the error carried one). */
    readonly exitCode?: number;
    readonly error?: RunError;
}

/**
 * A finished parent run as seen by its descendants in `ctx.chain`, including its in-memory result.
 * With `when: 'failed'` or `'finished'` a parent may not have succeeded: check `outcome`.
 */
export interface RunSummary {
    readonly id: string;
    readonly task: string;
    readonly startedAt: string;
    readonly finishedAt: string;
    readonly durationMs: number;
    readonly outcome: RunOutcome;
    readonly error?: RunError;
    /** What the action returned; undefined unless `outcome` is `success`. Kept in memory only, never stored. */
    readonly result: unknown;
}
