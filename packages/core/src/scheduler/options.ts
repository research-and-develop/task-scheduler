import { randomUUID } from 'node:crypto';
import { consoleLogger, type Logger } from '../log/logger.ts';
import { MemoryStore } from '../store/memory-store.ts';
import type { Store } from '../store/store.ts';
import { systemClock, type Clock } from '../time/clock.ts';
import { parseDuration, type DurationInput } from '../time/duration.ts';
import { mathRandom, type Random } from '../time/random.ts';

export interface SchedulerOptions {
    /** Time source and timers. Default: the system clock. Tests pass `createFakeClock()` from `/testing`. */
    clock?: Clock;
    /** Random source for time-window schedules. Default: Math.random. */
    random?: Random;
    /** Creates run ids. Default: crypto.randomUUID. */
    createId?: () => string;
    /** Receives scheduler and `ctx.log()` entries. Default: `consoleLogger()` (info and above). */
    logger?: Logger;
    /** Where finished runs are recorded. Default: an in-memory store keeping `historyLimit` runs per task. */
    store?: Store;
    /** Runs kept per task by the default in-memory store. Default 100. Not allowed together with `store`. */
    historyLimit?: number;
    /** How long `stop()` waits for running tasks before cancelling them. Default `'30s'`. */
    gracePeriod?: DurationInput;
    /**
     * Most runs in progress at once, across all tasks. Runs over the limit wait their turn
     * (status `queued`) in the order they came due. Default: no limit.
     */
    maxConcurrent?: number;
}

export interface ResolvedOptions {
    readonly clock: Clock;
    readonly random: Random;
    readonly createId: () => string;
    readonly logger: Logger;
    readonly store: Store;
    readonly gracePeriodMs: number;
    readonly maxConcurrent: number;
}

export function resolveOptions(options: SchedulerOptions): ResolvedOptions {
    if (options.store !== undefined && options.historyLimit !== undefined) {
        throw new TypeError('historyLimit only applies to the default in-memory store; configure your own store instead');
    }
    const { maxConcurrent = Infinity } = options;
    if (maxConcurrent !== Infinity && (!Number.isInteger(maxConcurrent) || maxConcurrent < 1)) {
        throw new RangeError(`maxConcurrent must be a whole number of at least 1, got ${maxConcurrent}`);
    }
    return {
        clock: options.clock ?? systemClock(),
        random: options.random ?? mathRandom,
        createId: options.createId ?? (() => randomUUID()),
        logger: options.logger ?? consoleLogger(),
        store:
            options.store ??
            new MemoryStore(options.historyLimit === undefined ? {} : { historyLimit: options.historyLimit }),
        gracePeriodMs: parseDuration(options.gracePeriod ?? '30s', 'gracePeriod'),
        maxConcurrent
    };
}
