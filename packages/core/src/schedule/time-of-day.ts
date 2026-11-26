import { ErrorCode, ScheduleError } from '../errors.ts';

const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** Parses `'H:MM'`, `'HH:MM'` or `'HH:MM:SS'` into seconds since midnight. */
export function parseTimeOfDay(text: string, path: string): number {
    const match = TIME.exec(text.trim());
    const [, h = '', m = '', s = '0'] = match ?? [];
    const hours = Number(h);
    const minutes = Number(m);
    const seconds = Number(s);
    if (!match || hours > 23 || minutes > 59 || seconds > 59) {
        throw new ScheduleError(
            ErrorCode.INVALID_SCHEDULE,
            `${JSON.stringify(text)} is not a time like "09:30" or "21:05:30"`,
            path
        );
    }
    return hours * 3600 + minutes * 60 + seconds;
}

/** Parses a daily window like `'09:00-11:30'` into inclusive seconds-of-day bounds. */
export function parseWindow(text: string, path: string): { startSec: number; endSec: number } {
    if (typeof text !== 'string') {
        throw new ScheduleError(ErrorCode.INVALID_SCHEDULE, `expected a string like "09:00-11:30"`, path);
    }
    const parts = text.split('-');
    if (parts.length !== 2) {
        throw new ScheduleError(
            ErrorCode.INVALID_SCHEDULE,
            `${JSON.stringify(text)} is not a window like "09:00-11:30"`,
            path
        );
    }
    const startSec = parseTimeOfDay(parts[0] ?? '', path);
    const endSec = parseTimeOfDay(parts[1] ?? '', path);
    if (endSec < startSec) {
        throw new ScheduleError(
            ErrorCode.INVALID_SCHEDULE,
            `window ${JSON.stringify(text)} crosses midnight, which isn't supported yet; split it into two tasks`,
            path
        );
    }
    return { startSec, endSec };
}
