import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { SchedulerEventMap } from '../events/event-map.ts';
import { TypedEmitter } from '../events/emitter.ts';
import type { LogEntry, LogLevel } from '../log/logger.ts';
import { toRunError } from '../run/outcome.ts';
import type { RunError } from '../run/types.ts';
import { TaskRegistry } from './registry.ts';
import type { ResolvedOptions } from './options.ts';

/** How the scheduler's parts tell persistence about changes. Does nothing without a state store. */
export interface PersistHooks {
    /** Whether task state is saved: the store is a state store. */
    readonly enabled: boolean;
    /** Task state changed: save it soon. Cheap; call it wherever `TaskState` changes. */
    touch(): void;
    /** A history write in progress, which `stop()` waits for before the final save. */
    track(write: Promise<unknown>): void;
    /** The store refused a history write because this scheduler lost the lease: stop, once. */
    lost(cause: unknown): void;
    /**
     * Calls `body` once the lease can be relied on: at once, unless no renewal succeeded for a while (a sleep, a blocked
     * event loop). Then the store is asked first, and `body` is dropped if another scheduler took over.
     */
    whenFresh(body: () => void): void;
    /** A task was removed: its stored entry goes in the next save. */
    removed(name: string): void;
}

/** The hooks of a scheduler whose store keeps history only. */
export const NO_PERSISTENCE: PersistHooks = Object.freeze({
    enabled: false,
    touch() {},
    track() {},
    lost() {},
    whenFresh: (body: () => void) => body(),
    removed() {}
});

/** What the scheduler's parts share: options, tasks, events, and safe ways to log and report errors. */
export interface SchedulerContext {
    readonly options: ResolvedOptions;
    readonly registry: TaskRegistry;
    readonly events: TypedEmitter<SchedulerEventMap>;
    readonly persist: PersistHooks;
    /** Whether new runs may start. */
    isRunning(): boolean;
    /** Sends an entry to the logger. Never throws; a failing logger is reported as `scheduler:error`. */
    writeLog(entry: LogEntry): Promise<void>;
    /** Shorthand for scheduler-internal log lines. */
    log(level: LogLevel, message: string, task?: string, meta?: LogEntry['meta']): void;
    /** Emits `scheduler:error` and logs it. Never throws. */
    reportError(error: unknown, task?: string): void;
}

function asError(error: unknown, task: string | undefined): Error {
    if (error instanceof Error) {
        return error;
    }
    return new TaskSchedulerError(ErrorCode.INTERNAL, String(error), task === undefined ? {} : { task });
}

/**
 * The log fields for a reported error. The scheduler often wraps the real error ("the store failed…"), so the
 * cause's message joins the text, and both errors go in meta with their stacks: a logger alone can report it in full.
 */
function errorEntry(error: Error): { message: string; meta: LogEntry['meta'] } {
    const { cause } = error;
    if (cause === undefined) {
        return { message: error.message, meta: { error: toRunError(error) } };
    }
    const reason: RunError = cause instanceof Error ? toRunError(cause) : { name: typeof cause, message: String(cause) };
    return { message: `${error.message}: ${reason.message}`, meta: { error: toRunError(error), cause: reason } };
}

export function createContext(
    options: ResolvedOptions,
    isRunning: () => boolean,
    persist: PersistHooks = NO_PERSISTENCE
): SchedulerContext {
    const { logger, clock } = options;

    // Last-resort logging for failures inside error reporting itself: never emits, never throws.
    const logQuietly = (entry: LogEntry) => {
        try {
            Promise.resolve(logger.log(entry)).catch(() => {});
        } catch {
            // nothing left to report to
        }
    };

    const events: TypedEmitter<SchedulerEventMap> = new TypedEmitter((error, event) => {
        const failure = new TaskSchedulerError(ErrorCode.INTERNAL, `a "${String(event)}" event listener threw`, {
            cause: error
        });
        if (event === 'scheduler:error') {
            // Reporting this as another scheduler:error would loop.
            logQuietly({ time: new Date(clock.now()), level: 'error', ...errorEntry(failure) });
        } else {
            context.reportError(failure);
        }
    });

    const emitLoggerError = (error: unknown) =>
        events.emit(
            'scheduler:error',
            new TaskSchedulerError(ErrorCode.INTERNAL, 'the logger failed', { cause: error })
        );

    const context: SchedulerContext = {
        options,
        registry: new TaskRegistry(),
        events,
        persist,
        isRunning,
        writeLog(entry) {
            try {
                return Promise.resolve(logger.log(entry)).catch(emitLoggerError);
            } catch (error) {
                emitLoggerError(error);
                return Promise.resolve();
            }
        },
        log(level, message, task, meta) {
            void context.writeLog({
                time: new Date(clock.now()),
                level,
                message,
                ...(task === undefined ? {} : { task }),
                ...(meta === undefined ? {} : { meta })
            });
        },
        reportError(error, task) {
            const failure = asError(error, task);
            events.emit('scheduler:error', failure);
            const taskName = task ?? (failure instanceof TaskSchedulerError ? failure.task : undefined);
            const { message, meta } = errorEntry(failure);
            context.log('error', message, taskName, meta);
        }
    };
    return context;
}
