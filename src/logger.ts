export interface ILogger {
    log: (...params: any[]) => void;
    assert: (condition?: boolean, ...data: any[]) => void;
    crit: (...params: any[]) => void;
    error: (...params: any[]) => void;
    warn: (...params: any[]) => void;
    notice: (...params: any[]) => void;
    info: (...params: any[]) => void;
    debug: (...params: any[]) => void;
}

// Default Console Logger Implementation
const consoleLogger: ILogger = {
    log: (...params: any[]) => console.log(...params),
    assert: (condition?: boolean, ...data: any[]) => console.assert(condition, ...data),
    crit: (...params: any[]) => console.error('[CRITICAL]', ...params), // Map crit to error for console
    error: (...params: any[]) => console.error(...params),
    warn: (...params: any[]) => console.warn(...params), // Map warning to console.warn
    notice: (...params: any[]) => console.info('[NOTICE]', ...params), // Map notice to info for console
    info: (...params: any[]) => console.info(...params),
    debug: (...params: any[]) => console.debug(...params)
};

// The currently active logger, initially the consoleLogger
let currentLogger: ILogger = consoleLogger;

/**
 * Allows switching the underlying logger implementation.
 * @param newLogger An object conforming to the ILogger interface.
 */
export function setLogger(newLogger: ILogger): void {
    currentLogger = newLogger;
}

const logger: ILogger = {
    log: (...params) => currentLogger.log(...params),
    assert: (condition?, ...data) => currentLogger.assert(condition, ...data),
    crit: (...params) => currentLogger.crit(...params),
    error: (...params) => currentLogger.error(...params),
    warn: (...params) => currentLogger.warn(...params),
    notice: (...params) => currentLogger.notice(...params),
    info: (...params) => currentLogger.info(...params),
    debug: (...params) => currentLogger.debug(...params)
};

export default logger;
