import { afterEach, describe, expect, it, vi } from 'vitest';
import { consoleLogger, type LogEntry } from '../../src/log/logger.ts';

const TIME = new Date(Date.UTC(2026, 0, 5, 8, 0, 0));
const entry = (fields: Partial<LogEntry>): LogEntry => ({ time: TIME, level: 'info', message: 'hello', ...fields });

describe('consoleLogger', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('writes "<time> <LEVEL> [task] message" to the console method for the level', () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const logger = consoleLogger();
        logger.log(entry({ task: 'fetch' }));
        logger.log(entry({ level: 'error', message: 'kaput' }));
        expect(info).toHaveBeenCalledWith('2026-01-05T08:00:00.000Z INFO [fetch] hello');
        expect(error).toHaveBeenCalledWith('2026-01-05T08:00:00.000Z ERROR kaput');
    });

    it('drops entries below minLevel (default info)', () => {
        const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
        consoleLogger().log(entry({ level: 'debug' }));
        expect(debug).not.toHaveBeenCalled();
        consoleLogger({ minLevel: 'debug' }).log(entry({ level: 'debug' }));
        expect(debug).toHaveBeenCalledOnce();
    });

    it('appends meta as an object', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        consoleLogger().log(entry({ level: 'warn', meta: { type: 'telegram' } }));
        expect(warn).toHaveBeenCalledWith('2026-01-05T08:00:00.000Z WARN hello', { type: 'telegram' });
    });

    it('prints meta.error.stack as lines below the entry instead of an escaped string', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const stack = 'Error: kaput\n    at action (main.ts:3:9)';
        const logger = consoleLogger();
        logger.log(entry({ level: 'error', message: 'run 1 ended with failure: kaput', meta: { error: { name: 'Error', message: 'kaput', stack } } }));
        logger.log(entry({ level: 'error', message: 'with more', meta: { error: { stack }, type: 'telegram' } }));
        expect(error).toHaveBeenNthCalledWith(1, `2026-01-05T08:00:00.000Z ERROR run 1 ended with failure: kaput\n${stack}`);
        expect(error).toHaveBeenNthCalledWith(2, `2026-01-05T08:00:00.000Z ERROR with more\n${stack}`, { type: 'telegram' });
    });

    it('prints a meta.cause stack after the error stack, as "Caused by:"', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const meta = { error: { stack: 'TaskSchedulerError: the store failed' }, cause: { stack: 'RangeError: disk full' }, task: 7 };
        consoleLogger().log(entry({ level: 'error', message: 'the store failed: disk full', meta }));
        expect(error).toHaveBeenCalledWith(
            '2026-01-05T08:00:00.000Z ERROR the store failed: disk full\nTaskSchedulerError: the store failed\nCaused by: RangeError: disk full',
            { task: 7 }
        );
    });

    it('leaves a meta.error without a string stack as it is', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        consoleLogger().log(entry({ level: 'error', meta: { error: 'just text' } }));
        expect(error).toHaveBeenCalledWith('2026-01-05T08:00:00.000Z ERROR hello', { error: 'just text' });
    });
});
