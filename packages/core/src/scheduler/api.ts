import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { SchedulerEventMap } from '../events/event-map.ts';
import type { RunQuery, RunRecord } from '../run/types.ts';
import { validateGraph } from '../task/graph.ts';
import { normalizeTask } from '../task/normalize.ts';
import type { TaskSnapshot } from '../task/snapshot.ts';
import type { TaskDefinition } from '../task/types.ts';
import type { DurationInput } from '../time/duration.ts';
import type { SchedulerContext } from './context.ts';
import type { SchedulerControls } from './controls.ts';
import type { Lifecycle, SchedulerState } from './lifecycle.ts';
import { snapshot, type TaskRuntime } from './runtime.ts';

export interface StopOptions {
    /** How long to wait for running tasks before cancelling them. Default: the scheduler's `gracePeriod`. */
    gracePeriod?: DurationInput;
}

export interface Scheduler extends SchedulerControls, AsyncDisposable {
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

/** The parts `createScheduler` wires together, which the public methods are built on. */
export interface ApiParts {
    readonly ctx: SchedulerContext;
    readonly lifecycle: Lifecycle;
    readonly controls: SchedulerControls;
    /** Starts a task's life on a running scheduler: its startup run and its first planned run. */
    activate(runtime: TaskRuntime): void;
    stop(options?: StopOptions): Promise<void>;
}

/** The public `Scheduler` object: argument checks and state rules, delegating the work to the parts. */
export function createApi({ ctx, lifecycle, controls, activate, stop }: ApiParts): Scheduler {
    const { registry, events } = ctx;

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
        ...controls,

        get(name) {
            const runtime = registry.get(name);
            return runtime === undefined ? undefined : snapshot(runtime);
        },

        list() {
            return registry.all().map(snapshot);
        },

        async history(query = {}) {
            return ctx.options.store.listRuns(query);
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
