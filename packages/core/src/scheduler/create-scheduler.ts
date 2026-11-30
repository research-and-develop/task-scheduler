import { inProcessExecutor } from '../execute/in-process.ts';
import { parseDuration } from '../time/duration.ts';
import { createApi, type Scheduler, type StopOptions } from './api.ts';
import { createContext } from './context.ts';
import { createControls } from './controls.ts';
import { Dispatcher } from './dispatcher.ts';
import { Lifecycle } from './lifecycle.ts';
import { resolveOptions, type SchedulerOptions } from './options.ts';
import { Planner } from './planner.ts';
import type { TaskRuntime } from './runtime.ts';
import { abortable, parseSettledOptions, type SettledOptions } from './settled.ts';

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
    const ctx = createContext(resolved, () => lifecycle.running);
    const { registry, events } = ctx;
    const planner = new Planner(ctx, (runtime, at) =>
        dispatcher.submit(runtime, { trigger: 'schedule', scheduledFor: at, parents: [], input: undefined, attempt: 1 })
    );
    const dispatcher = new Dispatcher(ctx, planner, inProcessExecutor, resolved.maxConcurrent);
    const controls = createControls({ ctx, lifecycle, planner, dispatcher });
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
            lifecycle.toStopped();
            dispatcher.waiters.releaseAll();
            events.emit('scheduler:stopped');
        })();
        return stopping;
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

    return createApi({ ctx, lifecycle, controls, activate, stop, settled });
}
