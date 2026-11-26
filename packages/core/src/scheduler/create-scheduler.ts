import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { SchedulerEventMap } from '../events/event-map.ts';
import { inProcessExecutor } from '../execute/in-process.ts';
import type { RunQuery, RunRecord } from '../run/types.ts';
import { validateGraph } from '../task/graph.ts';
import { normalizeTask } from '../task/normalize.ts';
import { snapshot, type TaskRuntime } from '../task/registry.ts';
import type { TaskDefinition, TaskSnapshot } from '../task/types.ts';
import { parseDuration, type DurationInput } from '../time/duration.ts';
import { createContext } from './context.ts';
import { Dispatcher } from './dispatcher.ts';
import { Lifecycle, type SchedulerState } from './lifecycle.ts';
import { resolveOptions, type SchedulerOptions } from './options.ts';
import { Planner } from './planner.ts';

export interface StopOptions {
    /** How long to wait for running tasks before cancelling them. Default: the scheduler's `gracePeriod`. */
    gracePeriod?: DurationInput;
}

export interface Scheduler extends AsyncDisposable {
    /** Current lifecycle state. */
    readonly state: SchedulerState;
    /**
     * Adds a task. Chainable. Throws if the definition is invalid or the name is taken.
     * Added to a running scheduler, the task is planned right away (and runs at once if `runOnStart`).
     */
    add<Args, Result>(task: TaskDefinition<Args, Result>): this;
    /** Checks the task graph, then starts planning and running tasks. Throws if a task runs after an unknown task or tasks form a loop. */
    start(): Promise<void>;
    /** Stops planning new runs, waits up to the grace period for running ones, then cancels the rest. Safe to call more than once. */
    stop(options?: StopOptions): Promise<void>;
    get(name: string): TaskSnapshot | undefined;
    list(): TaskSnapshot[];
    /** Finished runs from the store, newest first. */
    history(query?: RunQuery): Promise<RunRecord[]>;
    /** Subscribes to an event; returns a function that unsubscribes. */
    on<E extends keyof SchedulerEventMap>(event: E, listener: (...args: SchedulerEventMap[E]) => void): () => void;
}

/**
 * Creates a scheduler. Nothing runs until `start()`.
 *
 * ```ts
 * const scheduler = createScheduler()
 *     .add({ name: 'fetch', schedule: { every: '5m' }, runOnStart: true, action: fetchRates })
 *     .add({ name: 'save', after: 'fetch', action: ctx => saveRates(ctx.input) });
 * await scheduler.start();
 * ```
 */
export function createScheduler(options: SchedulerOptions = {}): Scheduler {
    const resolved = resolveOptions(options);
    const lifecycle = new Lifecycle();
    const ctx = createContext(resolved, () => lifecycle.running);
    const { registry, events } = ctx;
    const planner = new Planner(ctx, (runtime, at) => dispatcher.dispatch(runtime, 'schedule', at));
    const dispatcher = new Dispatcher(ctx, planner, inProcessExecutor, lifecycle.cancelSignal);
    let stopping: Promise<void> | undefined;

    /** Starts a scheduled task's life: run it now (runOnStart) or plan its first run. */
    const activate = (runtime: TaskRuntime) => {
        const { trigger } = runtime.task;
        if (trigger.kind !== 'schedule') {
            return;
        }
        if (trigger.runOnStart) {
            dispatcher.dispatch(runtime, 'startup', resolved.clock.now());
        } else {
            planner.arm(runtime);
        }
    };

    const stop = async (stopOptions: StopOptions = {}): Promise<void> => {
        const graceMs =
            stopOptions.gracePeriod === undefined
                ? resolved.gracePeriodMs
                : parseDuration(stopOptions.gracePeriod, 'gracePeriod');
        if (stopping !== undefined) {
            return stopping;
        }
        const wasIdle = lifecycle.state === 'idle';
        if (!lifecycle.toStopping()) {
            return;
        }
        stopping = (async () => {
            events.emit('scheduler:stopping');
            planner.disarmAll();
            if (!wasIdle && dispatcher.active > 0) {
                ctx.log('info', `waiting up to ${graceMs} ms for ${dispatcher.active} running task(s)`);
                let graceTimer: { cancel(): void } | undefined;
                const graceOver = new Promise<void>(resolve => {
                    graceTimer = resolved.clock.setTimer(resolved.clock.now() + graceMs, resolve);
                });
                await Promise.race([dispatcher.drain(), graceOver]);
                graceTimer?.cancel();
                if (dispatcher.active > 0) {
                    ctx.log('warn', `cancelling ${dispatcher.active} task(s) still running after the grace period`);
                    lifecycle.cancelRuns();
                    await dispatcher.drain();
                }
            }
            lifecycle.toStopped();
            events.emit('scheduler:stopped');
        })();
        return stopping;
    };

    const scheduler: Scheduler = {
        get state() {
            return lifecycle.state;
        },

        add(definition) {
            if (lifecycle.state === 'stopping' || lifecycle.state === 'stopped') {
                throw new TaskSchedulerError(ErrorCode.INVALID_STATE, `can't add tasks to a ${lifecycle.state} scheduler`);
            }
            const task = normalizeTask(definition as TaskDefinition);
            if (registry.get(task.name) !== undefined) {
                throw new TaskSchedulerError(ErrorCode.DUPLICATE_TASK, `a task named "${task.name}" already exists`, {
                    task: task.name
                });
            }
            if (lifecycle.running) {
                // Before start the graph is checked as a whole in start(); afterwards each new task must fit in.
                validateGraph(new Map(registry.definitions()).set(task.name, task), [task]);
            }
            const runtime = registry.add(task);
            events.emit('task:added', snapshot(runtime));
            if (lifecycle.running) {
                activate(runtime);
            }
            return scheduler;
        },

        async start() {
            if (lifecycle.state === 'idle') {
                validateGraph(registry.definitions());
            }
            lifecycle.toRunning();
            events.emit('scheduler:started');
            ctx.log('info', `started with ${registry.all().length} task(s)`);
            for (const runtime of registry.all()) {
                activate(runtime);
            }
        },

        stop,

        get(name) {
            const runtime = registry.get(name);
            return runtime === undefined ? undefined : snapshot(runtime);
        },

        list() {
            return registry.all().map(snapshot);
        },

        async history(query = {}) {
            return resolved.store.listRuns(query);
        },

        on(event, listener) {
            return events.on(event, listener);
        },

        [Symbol.asyncDispose]() {
            return stop();
        }
    };
    return scheduler;
}
