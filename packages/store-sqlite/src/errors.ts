import { ErrorCode, TaskSchedulerError } from '@research-and-develop/task-scheduler';

/** SQLite's primary result codes this store tells apart (the low byte of `errcode`). */
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The primary SQLite result code of a `node:sqlite` error, from `errcode` or, failing that, the message. */
function primaryCode(error: unknown): number | undefined {
    const errcode = (error as { errcode?: unknown } | null)?.errcode;
    if (typeof errcode === 'number') return errcode & 0xff;
    const message = messageOf(error);
    if (/database is locked|database table is locked/i.test(message)) return SQLITE_BUSY;
    if (/file is not a database/i.test(message)) return SQLITE_NOTADB;
    if (/database disk image is malformed/i.test(message)) return SQLITE_CORRUPT;
    return undefined;
}

/** The database can't be used as a store: STORE_INVALID, with the path and the way out. */
export function invalidDatabase(path: string, problem: string, fix?: string): TaskSchedulerError {
    return new TaskSchedulerError(
        ErrorCode.STORE_INVALID,
        `${path} ${problem}; ${fix ?? 'restore it from a backup, or move it aside to start fresh (with the scheduler stopped)'}`
    );
}

/** A task's state that JSON can't hold (a cycle, a BigInt): INVALID_ARGUMENT, naming the task. */
export function unsavableState(task: string, error: unknown): TaskSchedulerError {
    return new TaskSchedulerError(ErrorCode.INVALID_ARGUMENT, `the state of task "${task}" can't be saved as JSON: ${messageOf(error)}`, {
        task,
        cause: error
    });
}

/**
 * A `node:sqlite` failure as the scheduler's error: STORE_INVALID for a file that isn't a database or is
 * corrupt, INTERNAL (with the cause) for everything else, including a database another connection is writing:
 * the lease, not SQLite's lock, decides who owns the store, and a failed save or renewal is tried again.
 */
export function toStoreError(error: unknown, path: string, action: string): TaskSchedulerError {
    if (error instanceof TaskSchedulerError || (error as { name?: unknown } | null)?.name === 'TaskSchedulerError') {
        return error as TaskSchedulerError;
    }
    const code = primaryCode(error);
    if (code === SQLITE_NOTADB) return invalidDatabase(path, "isn't a SQLite database");
    if (code === SQLITE_CORRUPT) return invalidDatabase(path, `is corrupt (${messageOf(error)})`);
    const why = code === SQLITE_BUSY || code === SQLITE_LOCKED ? 'another connection is writing to it' : messageOf(error);
    return new TaskSchedulerError(ErrorCode.INTERNAL, `couldn't ${action} ${path}: ${why}`, { cause: error });
}
