import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { SchedulerEventMap } from '../events/event-map.ts';
import { parseRunQuery, type HistoryPage, type RunQuery } from '../run/query.ts';
import { validateGraph } from '../task/graph.ts';
import { normalizeTask } from '../task/normalize.ts';
import { taskName, type TaskName } from '../task/define.ts';
import type { TaskSnapshot } from '../task/snapshot.ts';
import type { TaskDefinition } from '../task/types.ts';
import type { DurationInput } from '../time/duration.ts';
import type { SchedulerContext } from './context.ts';
import type { SchedulerControls } from './controls.ts';
import type { Lifecycle, SchedulerState } from './lifecycle.ts';
import { snapshot, type TaskRuntime } from './runtime.ts';
import type { SettledOptions } from './settled.ts';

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
    /**
     * Resolves once no work is pending: no attempt running, no run waiting for a slot or in a queue, and no
     * retry waiting, across all tasks. Children that a finishing run triggers count. Future schedule timers
     * don't. Handy in tests and scripts: `await scheduler.trigger('a'); await scheduler.settled();`.
     *
     * Resolves at once before `start()` and after `stop()`; while stopping, when `stop()` completes.
     * A retry hours away, or an action that never returns, keeps it waiting: pass `{ signal }` to give up,
     * which rejects with the signal's reason. Throws INVALID_ARGUMENT for bad options.
     */
    settled(options?: SettledOptions): Promise<void>;
    /** The task's snapshot, by name or `TaskRef`, or undefined if there's no such task. */
    get(task: TaskName): TaskSnapshot | undefined;
    list(): TaskSnapshot[];
    /**
     * Finished runs from the store, newest recorded first, one page at a time (100 by default, at most 1000).
     * Pass a page's `next` as `cursor` to get the matching runs recorded before it; `next` is absent on the
     * last page. Rejects with INVALID_ARGUMENT for a bad query or a cursor the store can't read.
     */
    history(query?: RunQuery): Promise<HistoryPage>;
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
    settled(options?: SettledOptions): Promise<void>;
}

/** The public `Scheduler` object: argument checks and state rules, delegating the work to the parts. */
export function createApi({ ctx, lifecycle, controls, activate, stop, settled }: ApiParts): Scheduler {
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
            const runtime = registry.add(task, definition as TaskDefinition);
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
        settled,
        ...controls,

        get(task) {
            const runtime = registry.get(taskName(task));
            return runtime === undefined ? undefined : snapshot(runtime);
        },

        list() {
            return registry.all().map(snapshot);
        },

        async history(query) {
            const page = await ctx.options.store.listRuns(parseRunQuery(query));
            return page.next === undefined ? { runs: [...page.runs] } : { runs: [...page.runs], next: page.next };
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
