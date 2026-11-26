import { ErrorCode, TaskSchedulerError } from '../errors.ts';

/** A duration in milliseconds (`5000`, `'5000'`) or with units (`'500ms'`, `'30s'`, `'5m'`, `'1h30m'`, `'2d'`, `'1w'`). */
export type DurationInput = number | string;

const UNIT_MS = {
    ms: 1,
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
    w: 604_800_000
} as const;

const PLAIN_NUMBER = /^\d+(?:\.\d+)?$/;
const WITH_UNITS = /^(?:\s*\d+(?:\.\d+)?\s*(?:ms|s|m|h|d|w)\s*)+$/;
const PART = /(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)/g;

/**
 * Parses a duration into milliseconds.
 * @param label names the input in error messages, e.g. `schedule.every`.
 */
export function parseDuration(input: DurationInput, label = 'duration'): number {
    const fail = (why: string): never => {
        throw new TaskSchedulerError(
            ErrorCode.INVALID_DURATION,
            `${label}: ${why} (got ${JSON.stringify(input)})`
        );
    };

    let ms: number;
    if (typeof input === 'number') {
        ms = input;
    } else if (typeof input === 'string') {
        const text = input.trim().toLowerCase();
        if (PLAIN_NUMBER.test(text)) {
            ms = Number(text);
        } else if (WITH_UNITS.test(text)) {
            ms = 0;
            for (const [, amount, unit] of text.matchAll(PART)) {
                ms += Number(amount) * UNIT_MS[unit as keyof typeof UNIT_MS];
            }
        } else {
            return fail('expected milliseconds or a value like "30s", "5m", "1h30m"');
        }
    } else {
        return fail('expected a number of milliseconds or a string');
    }

    if (!Number.isFinite(ms) || ms < 0) {
        return fail('must be a finite, non-negative duration');
    }
    return Math.round(ms);
}
