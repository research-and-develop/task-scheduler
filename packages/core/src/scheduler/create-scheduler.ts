import { inProcessExecutor } from '../execute/in-process.ts';
import { validateGraph } from '../task/graph.ts';
import { parseDuration } from '../time/duration.ts';
import { createApi, type Scheduler, type StopOptions } from './api.ts';
import { activate, type MissedRun } from './catch-up.ts';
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
import { STORE_ANSWER_MS } from './settles-within.ts';
import { missedLine, startLine } from './start-report.ts';

export type { Scheduler, StopOptions } from './api.ts';

/** The longest `stop()` waits for the final save, however long the grace period: by then the lease ran out. */
const MAX_SAVE_MS = 30_000;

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
        lost: (cause: unknown) => persistence?.hooks.lost(cause),
        whenFresh: (body: () => void) => persistence?.hooks.whenFresh(body),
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

    /** Starts the life of tasks (catch-up, startup run, planning) and logs what they missed. */
    const activateAll = (runtimes: readonly TaskRuntime[]) => {
        const missed: MissedRun[] = [];
        for (const runtime of runtimes) missed.push(...activate({ ctx, planner, dispatcher }, runtime));
        const line = missedLine(missed);
        if (line !== undefined) ctx.log(line.level, line.message);
        const once = runtimes.filter(runtime => runtime.task.catchUp === 'once').map(runtime => runtime.task.name);
        if (!ctx.persist.enabled && once.length > 0) {
            ctx.log('warn', `catchUp: 'once' finds missed runs only with a state store, so nothing is made up for: ${once.join(', ')}`);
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
        activateAll(registry.all());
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
        const stopBy = resolved.clock.now() + graceMs;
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
            // The final save gets the rest of the grace period, within reason.
            const saveLimitMs = Math.min(Math.max(stopBy - resolved.clock.now(), STORE_ANSWER_MS), MAX_SAVE_MS);
            await persistence?.stop(!wasIdle, saveLimitMs);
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
        activateAll([runtime]);
    };
    const scheduler = createApi({ ctx, lifecycle, controls, activate: added, start, stop, settled });
    Object.defineProperty(scheduler, CRASH, { value: crash });
    return scheduler;
}
