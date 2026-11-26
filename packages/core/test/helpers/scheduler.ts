import type { LogEntry } from '../../src/log/logger.ts';
import { createScheduler } from '../../src/scheduler/create-scheduler.ts';
import type { SchedulerOptions } from '../../src/scheduler/options.ts';
import { createFakeClock, seededRandom } from '../../src/testing.ts';
import { local } from './local.ts';

export interface TestSchedulerOptions extends Omit<SchedulerOptions, 'clock'> {
    start?: number;
}

/** A scheduler on a fake clock (Monday 2023-11-20 10:00 local by default) with captured errors and logs. */
export function makeScheduler(options: TestSchedulerOptions = {}) {
    const { start = local(2023, 11, 20, 10), ...rest } = options;
    const clock = createFakeClock(start);
    const errors: Error[] = [];
    const logs: LogEntry[] = [];
    let id = 0;
    const scheduler = createScheduler({
        clock,
        random: seededRandom(1),
        createId: () => `run-${++id}`,
        logger: { log: entry => void logs.push(entry) },
        ...rest
    });
    scheduler.on('scheduler:error', error => errors.push(error));
    return { scheduler, clock, errors, logs };
}

/** A promise you resolve from the outside, for actions that should wait. */
export function deferred<T = void>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}
