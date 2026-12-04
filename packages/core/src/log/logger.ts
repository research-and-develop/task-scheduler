export type LogLevel = 'debug' | 'info' | 'notice' | 'warn' | 'error' | 'crit';

export const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'notice', 'warn', 'error', 'crit'];

/** One structured log line, from the scheduler itself or from an action's `ctx.log()`. */
export interface LogEntry {
    readonly time: Date;
    readonly level: LogLevel;
    readonly message: string;
    /** The task the entry is about, if any. */
    readonly task?: string;
    /** The run that wrote it, for entries from `ctx.log()`. */
    readonly runId?: string;
    /** Free-form extra data, e.g. `{ type: 'telegram' }` for a sink to route on. */
    readonly meta?: Readonly<Record<string, unknown>>;
}

/**
 * Receives every log entry. Return a promise to make `ctx.log()` wait for delivery
 * (e.g. a chat notification). Each scheduler has its own logger; there's no global one.
 */
export interface Logger {
    log(entry: LogEntry): void | Promise<void>;
}

/** Discards everything. */
export const silentLogger: Logger = { log() {} };

export interface ConsoleLoggerOptions {
    /** Entries below this level are dropped. Default `'info'`. */
    minLevel?: LogLevel;
}

/**
 * Writes entries to the console as `<ISO time> <LEVEL> [task] message`, with `meta` appended.
 * The stacks of `meta.error` and `meta.cause` (as on failures the scheduler logs) print on the lines below.
 */
export function consoleLogger(options: ConsoleLoggerOptions = {}): Logger {
    const min = LOG_LEVELS.indexOf(options.minLevel ?? 'info');
    return {
        log(entry) {
            if (LOG_LEVELS.indexOf(entry.level) < min) {
                return;
            }
            const scope = entry.task === undefined ? '' : ` [${entry.task}]`;
            const line = `${entry.time.toISOString()} ${entry.level.toUpperCase()}${scope} ${entry.message}`;
            const write =
                entry.level === 'error' || entry.level === 'crit' ? console.error
                : entry.level === 'warn' ? console.warn
                : entry.level === 'debug' ? console.debug
                : console.info;
            const { meta, stacks } = splitStacks(entry.meta);
            const text = [line, ...stacks].join('\n');
            if (meta === undefined) {
                write(text);
            } else {
                write(text, meta);
            }
        }
    };
}

const stackOf = (value: unknown): string | undefined =>
    typeof value === 'object' && value !== null && 'stack' in value && typeof value.stack === 'string' ? value.stack : undefined;

/**
 * Takes the stacks of `meta.error` and `meta.cause` out of `meta`, so the console prints them as lines rather than
 * escaped strings inside an object.
 */
function splitStacks(meta: LogEntry['meta']): { meta: LogEntry['meta']; stacks: string[] } {
    if (meta === undefined) {
        return { meta, stacks: [] };
    }
    const rest: Record<string, unknown> = { ...meta };
    const stacks: string[] = [];
    for (const [key, prefix] of [['error', ''], ['cause', 'Caused by: ']] as const) {
        const stack = stackOf(meta[key]);
        if (stack !== undefined) {
            stacks.push(prefix + stack);
            delete rest[key];
        }
    }
    return { meta: Object.keys(rest).length === 0 ? undefined : rest, stacks };
}
