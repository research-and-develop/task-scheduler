import type { RunSkippedEvent } from '../../src/events/event-map.ts';
import type { LogEntry } from '../../src/log/logger.ts';
import type { RunRecord } from '../../src/run/types.ts';
import { createScheduler } from '../../src/scheduler/create-scheduler.ts';
import type { SchedulerOptions } from '../../src/scheduler/options.ts';
import type { StateStore, StoredTask } from '../../src/store/store.ts';
import type { TaskDefinition } from '../../src/task/types.ts';
import { createFakeClock, createMemoryStateStore, seededRandom, type FakeClock } from '../../src/testing.ts';
import { local } from './local.ts';

/** A state store that keeps a copy of what was last saved for each task, so tests can read it while it's claimed. */
export function mirroredStore(inner: StateStore = createMemoryStateStore()) {
    const saved = new Map<string, Record<string, unknown>>();
    let saves = 0;
    const store: StateStore = {
        recordRun: run => inner.recordRun(run),
        listRuns: query => inner.listRuns(query),
        claim: request => inner.claim(request),
        renew: request => inner.renew(request),
        release: owner => inner.release(owner),
        async saveTasks(request, put: readonly StoredTask[], remove: readonly string[]) {
            await inner.saveTasks(request, put, remove);
            saves++;
            for (const name of remove) saved.delete(name);
            for (const task of put) saved.set(task.name, task.state as Record<string, unknown>);
        }
    };
    return { store, saved, saves: () => saves };
}

export interface PersistentOptions extends Omit<SchedulerOptions, 'clock' | 'store'> {
    readonly store: StateStore;
    /** Share one clock between the schedulers of a test. Default: a new one at Monday 2023-11-20 10:00 local. */
    readonly clock?: FakeClock;
}

/** A scheduler on a state store and a fake clock, with captured errors and logs. Call it again to "restart". */
export function makePersistent(options: PersistentOptions) {
    const { clock = createFakeClock(local(2023, 11, 20, 10)), store, ...rest } = options;
    const errors: Error[] = [];
    const logs: LogEntry[] = [];
    let id = 0;
    const scheduler = createScheduler({
        clock,
        store,
        random: seededRandom(1),
        createId: () => `run-${++id}`,
        logger: { log: entry => void logs.push(entry) },
        ...rest
    });
    scheduler.on('scheduler:error', error => errors.push(error));
    const messages = (level?: LogEntry['level']) =>
        logs.filter(entry => level === undefined || entry.level === level).map(entry => (entry.task === undefined ? '' : `${entry.task}: `) + entry.message);
    return { scheduler, clock, store, errors, logs, messages };
}

/** `makePersistent` with `tasks` added and started, recording the runs that start and the runs skipped from the beginning. */
export async function startPersistent(options: PersistentOptions, tasks: readonly TaskDefinition[]) {
    const run = makePersistent(options);
    const started: RunRecord[] = [];
    const skipped: RunSkippedEvent[] = [];
    run.scheduler.on('run:started', record => void started.push(record));
    run.scheduler.on('run:skipped', event => void skipped.push(event));
    for (const task of tasks) run.scheduler.add(task);
    await run.scheduler.start();
    return { ...run, started, skipped };
}
