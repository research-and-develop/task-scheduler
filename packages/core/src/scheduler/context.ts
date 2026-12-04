import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { SchedulerEventMap } from '../events/event-map.ts';
import { TypedEmitter } from '../events/emitter.ts';
import type { LogEntry, LogLevel } from '../log/logger.ts';
import { TaskRegistry } from './registry.ts';
import type { ResolvedOptions } from './options.ts';

/** What the scheduler's parts share: options, tasks, events, and safe ways to log and report errors. */
export interface SchedulerContext {
    readonly options: ResolvedOptions;
    readonly registry: TaskRegistry;
    readonly events: TypedEmitter<SchedulerEventMap>;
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

export function createContext(options: ResolvedOptions, isRunning: () => boolean): SchedulerContext {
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
            logQuietly({ time: new Date(clock.now()), level: 'error', message: `${failure.message}: ${String(error)}` });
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
            context.log('error', failure.message, taskName);
        }
    };
    return context;
}
