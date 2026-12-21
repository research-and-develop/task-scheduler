/** Machine-readable error codes. Compare against these instead of matching messages. */
export const ErrorCode = {
    /** A task definition is malformed (bad name, missing action, unknown option, ...). */
    INVALID_TASK: 'INVALID_TASK',
    /** A task with the same name was already added. */
    DUPLICATE_TASK: 'DUPLICATE_TASK',
    /** No task with the given name exists (`trigger`, `pause`, `resume`, `remove`, `update`). */
    UNKNOWN_TASK: 'UNKNOWN_TASK',
    /** A task can't be removed while other tasks run `after` it. */
    HAS_DEPENDENTS: 'HAS_DEPENDENTS',
    /** A task's `after` names a task that doesn't exist. */
    UNKNOWN_PARENT: 'UNKNOWN_PARENT',
    /** Tasks depend on each other in a loop. */
    DEPENDENCY_CYCLE: 'DEPENDENCY_CYCLE',
    /** A schedule is malformed (bad field value, mixed schedule kinds, ...). */
    INVALID_SCHEDULE: 'INVALID_SCHEDULE',
    /** A duration (`'5m'`, `3000`, ...) can't be parsed. */
    INVALID_DURATION: 'INVALID_DURATION',
    /** A schedule has no future occurrence within the search horizon. */
    NO_NEXT_RUN: 'NO_NEXT_RUN',
    /** A scheduler method got a malformed argument: unknown `trigger()` options, a malformed `update()` patch. */
    INVALID_ARGUMENT: 'INVALID_ARGUMENT',
    /** An operation isn't allowed in the scheduler's current state (e.g. start twice). */
    INVALID_STATE: 'INVALID_STATE',
    /** A task fired far more often than any schedule allows and was disabled. */
    RUNAWAY_TASK: 'RUNAWAY_TASK',
    /** A run exceeded its task's `timeout`. */
    TIMEOUT: 'TIMEOUT',
    /** A run was cancelled: the scheduler stopped, or `cancel(runId)` was called. */
    CANCELLED: 'CANCELLED',
    /** Something outside a run failed (store, logger, event listener). */
    INTERNAL: 'INTERNAL',
    /** Another scheduler holds the store's lease, or took it over from this one. */
    STORE_LOCKED: 'STORE_LOCKED',
    /** The store's data can't be read, or was written by a newer version of the scheduler. */
    STORE_INVALID: 'STORE_INVALID'
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export interface TaskSchedulerErrorOptions extends ErrorOptions {
    /** The task the error concerns, when there is one. */
    task?: string;
}

/** Base class for every error the scheduler throws or reports. */
export class TaskSchedulerError extends Error {
    readonly code: ErrorCode;
    readonly task: string | undefined;

    constructor(code: ErrorCode, message: string, options: TaskSchedulerErrorOptions = {}) {
        super(message, options.cause === undefined ? undefined : { cause: options.cause });
        this.name = 'TaskSchedulerError';
        this.code = code;
        this.task = options.task;
    }
}

/** A schedule (or one of its fields) is invalid. `path` points at the offending input, e.g. `schedule.hours`. */
export class ScheduleError extends TaskSchedulerError {
    readonly path: string;

    constructor(code: ErrorCode, message: string, path: string, options: TaskSchedulerErrorOptions = {}) {
        super(code, `${path}: ${message}`, options);
        this.name = 'ScheduleError';
        this.path = path;
    }
}

/**
 * Throw (or return) this from an action to fail a run with a specific exit code, or to stop
 * retries (`retryable: false`). Any other thrown or returned `Error` also fails the run, with
 * `exitCode` 1 unless it carries a numeric `exitCode` property, and is retried unless it carries
 * `retryable: false`.
 */
export class TaskFailure extends Error {
    readonly exitCode: number;
    /** False: the task's `retry` policy doesn't apply to this failure. Default true. */
    readonly retryable: boolean;

    constructor(message: string, options: { exitCode?: number; retryable?: boolean; cause?: unknown } = {}) {
        super(message, options.cause === undefined ? undefined : { cause: options.cause });
        this.name = 'TaskFailure';
        this.exitCode = options.exitCode ?? 1;
        this.retryable = options.retryable ?? true;
    }
}
