import { inProcessExecutor } from '../execute/in-process.ts';
import { validateGraph } from '../task/graph.ts';
import { parseDuration } from '../time/duration.ts';
import { createApi, type Scheduler, type StopOptions } from './api.ts';
import { createContext, NO_PERSISTENCE } from './context.ts';
import { createControls } from './controls.ts';
import { CRASH } from './crash.ts';
import { Dispatcher } from './dispatcher.ts';
import { Lifecycle } from './lifecycle.ts';
import { resolveOptions, type SchedulerOptions } from './options.ts';
import { Persistence, type RestoreSummary } from './persistence.ts';
import { Planner } from './planner.ts';
import type { TaskRuntime } from './runtime.ts';
import { abortable, parseSettledOptions, type SettledOptions } from './settled.ts';
import { startLine } from './start-report.ts';

export type { Scheduler, StopOptions } from './api.ts';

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
    const { stateStore } = resolved;
    const hooks = {
        enabled: true,
        touch: () => persistence?.hooks.touch(),
        track: (write: Promise<unknown>) => persistence?.hooks.track(write),
        removed: (name: string) => persistence?.hooks.removed(name)
    };
    const ctx = createContext(resolved, () => lifecycle.running, stateStore === undefined ? NO_PERSISTENCE : hooks);
    const { registry, events } = ctx;
    const planner = new Planner(ctx, (runtime, at) =>
        dispatcher.submit(runtime, {
            trigger: 'schedule',
            scheduledFor: at,
            occurrence: at,
            parents: [],
            input: undefined,
            attempt: 1
        })
    );
    const dispatcher = new Dispatcher(ctx, planner, inProcessExecutor, resolved.maxConcurrent);
    const controls = createControls({ ctx, lifecycle, planner, dispatcher });
    // Losing the store's lease: stop at once, cancelling runs, because another scheduler runs these tasks now.
    const fence = () => {
        void stop({ gracePeriod: 0 });
        dispatcher.cancelAll();
    };
    const persistence =
        stateStore === undefined ? undefined : new Persistence(ctx, stateStore, resolved.claimTimeoutMs, fence);
    let starting: Promise<void> | undefined;
    let stopping: Promise<void> | undefined;

    /**
     * Starts a scheduled task's life: run it now (runOnStart) and plan its next run. An `every`
     * schedule that runs on start is planned when that run finishes instead.
     * The startup run ignores `from` and `times` but not `until`: once that has passed, it is left out.
     */
    const activate = (runtime: TaskRuntime) => {
        const { trigger } = runtime.task;
        if (trigger.kind !== 'schedule' || runtime.state.paused !== undefined) {
            return;
        }
        // A task's first start (or a new trigger) owes nothing from before now.
        runtime.state.coveredUntil ??= resolved.clock.now();
        const { schedule } = trigger;
        const ended = schedule.kind !== 'once' && schedule.until !== undefined && resolved.clock.now() > schedule.until;
        const startup = trigger.runOnStart && !ended;
        if (startup) {
            dispatcher.submit(runtime, {
                trigger: 'startup',
                scheduledFor: resolved.clock.now(),
                parents: [],
                input: undefined,
                attempt: 1
            });
        }
        if (!(startup && schedule.kind === 'interval')) {
            planner.arm(runtime);
        }
    };

    const begin = (summary?: RestoreSummary) => {
        lifecycle.toRunning();
        persistence?.started();
        events.emit('scheduler:started');
        ctx.log('info', startLine(registry.all().length, resolved.clock.now(), summary));
        if (summary !== undefined && summary.unknown.length > 0) {
            ctx.log('info', `kept stored state of tasks that aren't added: ${summary.unknown.join(', ')}`);
        }
        for (const runtime of registry.all()) {
            activate(runtime);
        }
        // The first save writes every task, so the store lists them all from the first start.
        ctx.persist.touch();
    };

    const startNow = async (): Promise<void> => {
        if (lifecycle.state === 'idle') validateGraph(registry.definitions());
        if (persistence === undefined || lifecycle.state !== 'idle') {
            begin();
            return;
        }
        const summary = await persistence.claim();
        try {
            // Tasks added while claiming must fit in too.
            validateGraph(registry.definitions());
            begin(summary);
        } catch (error) {
            await persistence.stop(false);
            throw error;
        }
    };

    /** A second call while the first is still claiming the store gets the same promise. */
    const start = (): Promise<void> => {
        if (starting === undefined) {
            starting = startNow().finally(() => {
                starting = undefined;
            });
        }
        return starting;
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
            for (const runtime of registry.all()) {
                dispatcher.dropPending(runtime);
            }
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
                    dispatcher.cancelAll();
                    await dispatcher.drain();
                }
            }
            await persistence?.stop(!wasIdle);
            lifecycle.toStopped();
            dispatcher.waiters.releaseAll();
            events.emit('scheduler:stopped');
        })();
        return stopping;
    };

    /** What a killed process leaves behind: everything stops, and nothing is saved or released. */
    const crash = async (): Promise<void> => {
        persistence?.crash();
        lifecycle.toStopped();
        planner.disarmAll();
        for (const runtime of registry.all()) {
            dispatcher.dropPending(runtime);
        }
        dispatcher.cancelAll();
        await dispatcher.drain();
        dispatcher.waiters.releaseAll();
    };

    const settled = async (settledOptions?: SettledOptions): Promise<void> => {
        const signal = parseSettledOptions(settledOptions);
        if (lifecycle.state === 'stopping') {
            return abortable(stop(), signal);
        }
        if (!lifecycle.running) {
            return abortable(Promise.resolve(), signal);
        }
        return dispatcher.waiters.wait(signal);
    };

    const added = (runtime: TaskRuntime) => {
        persistence?.restore(runtime);
        activate(runtime);
    };
    const scheduler = createApi({ ctx, lifecycle, controls, activate: added, start, stop, settled });
    Object.defineProperty(scheduler, CRASH, { value: crash });
    return scheduler;
}
