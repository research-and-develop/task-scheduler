import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { Executor } from '../execute/executor.ts';
import type { ChainLink } from '../run/chain.ts';
import { runTask, type FinishedRun } from '../run/run-task.ts';
import type { RunTrigger } from '../run/types.ts';
import type { TaskRuntime } from '../task/registry.ts';
import type { SchedulerContext } from './context.ts';
import type { Planner } from './planner.ts';

/** More starts than this within one second means something is looping; the task gets disabled. */
export const RUNAWAY_STARTS_PER_SECOND = 1000;

/**
 * Starts runs and handles what happens after them: bookkeeping, history, re-planning,
 * and triggering dependent tasks. Runs are started, never awaited recursively, so a chain
 * of dependent tasks can't build up a call stack or re-enter itself.
 */
export class Dispatcher {
    readonly #ctx: SchedulerContext;
    readonly #planner: Planner;
    readonly #executor: Executor;
    readonly #stopSignal: AbortSignal;
    readonly #inFlight = new Set<Promise<void>>();

    constructor(ctx: SchedulerContext, planner: Planner, executor: Executor, stopSignal: AbortSignal) {
        this.#ctx = ctx;
        this.#planner = planner;
        this.#executor = executor;
        this.#stopSignal = stopSignal;
    }

    /** Number of runs in progress. */
    get active(): number {
        return this.#inFlight.size;
    }

    /** Starts a run unless the scheduler is stopping, the task is disabled, or it's already running. */
    dispatch(runtime: TaskRuntime, trigger: RunTrigger, scheduledFor: number, parent?: ChainLink): void {
        if (!this.#ctx.isRunning() || runtime.status === 'disabled') {
            return;
        }
        if (runtime.status === 'running') {
            // Only dependency triggers can get here: scheduled tasks re-arm after their run ends.
            this.#ctx.events.emit('run:skipped', {
                task: runtime.task.name,
                reason: 'overlap',
                parentRunId: parent?.record.id ?? ''
            });
            this.#ctx.log('warn', 'skipped: the previous run is still in progress', runtime.task.name);
            return;
        }
        if (!this.#withinRate(runtime)) {
            return;
        }

        runtime.status = 'running';
        const run = this.#run(runtime, trigger, scheduledFor, parent).finally(() => {
            this.#inFlight.delete(run);
        });
        this.#inFlight.add(run);
    }

    /** Resolves once no runs are in progress (including runs that finish while waiting). */
    async drain(): Promise<void> {
        while (this.#inFlight.size > 0) {
            await Promise.allSettled([...this.#inFlight]);
        }
    }

    async #run(runtime: TaskRuntime, trigger: RunTrigger, scheduledFor: number, parent?: ChainLink): Promise<void> {
        const { task } = runtime;
        const { events } = this.#ctx;
        let finished: FinishedRun;
        try {
            finished = await runTask(
                { task, trigger, scheduledFor, ...(parent === undefined ? {} : { parent }) },
                {
                    clock: this.#ctx.options.clock,
                    createId: this.#ctx.options.createId,
                    executor: this.#executor,
                    stopSignal: this.#stopSignal,
                    writeLog: async entry => {
                        events.emit('run:log', { task: task.name, runId: entry.runId ?? '', entry });
                        await this.#ctx.writeLog(entry);
                    },
                    onStart: record => {
                        events.emit('run:started', record);
                        this.#ctx.log('debug', `run ${record.id} started (${trigger})`, task.name);
                    }
                }
            );
        } catch (error) {
            // runTask never throws; if it somehow did, keep the task alive.
            runtime.status = 'idle';
            this.#ctx.reportError(error, task.name);
            this.#planner.arm(runtime);
            return;
        }

        const { record } = finished;
        runtime.runCount++;
        runtime.lastRun = record;
        if (trigger === 'schedule') {
            runtime.lastScheduledFor = scheduledFor;
        }
        if (runtime.status === 'running') {
            runtime.status = 'idle'; // keep 'disabled' if that happened meanwhile
        }

        if (record.outcome === 'success') {
            this.#ctx.log('debug', `run ${record.id} succeeded in ${record.durationMs} ms`, task.name);
        } else {
            this.#ctx.log('error', `run ${record.id} ended with ${record.outcome}: ${record.error?.message ?? ''}`, task.name);
        }
        events.emit('run:finished', record);
        this.#recordRun(finished);

        this.#planner.arm(runtime);
        this.#triggerChildren(runtime, finished);
    }

    #recordRun({ record }: FinishedRun): void {
        try {
            const pending = this.#ctx.options.store.recordRun(record);
            if (pending instanceof Promise) {
                pending.catch(error => this.#reportStoreError(error, record.task));
            }
        } catch (error) {
            this.#reportStoreError(error, record.task);
        }
    }

    #reportStoreError(error: unknown, task: string): void {
        this.#ctx.reportError(
            new TaskSchedulerError(ErrorCode.INTERNAL, 'the store failed to record a run', { task, cause: error }),
            task
        );
    }

    #triggerChildren(runtime: TaskRuntime, finished: FinishedRun): void {
        const children = this.#ctx.registry.children(runtime.task.name);
        if (children.length === 0) {
            return;
        }
        if (finished.record.outcome !== 'success') {
            for (const child of children) {
                this.#ctx.events.emit('run:skipped', {
                    task: child.task.name,
                    reason: 'parent-failed',
                    parentRunId: finished.record.id
                });
            }
            return;
        }
        const now = this.#ctx.options.clock.now();
        for (const child of children) {
            this.dispatch(child, 'dependency', now, finished);
        }
    }

    /** Runaway guard: far more starts per second than any schedule allows means a bug; disable the task. */
    #withinRate(runtime: TaskRuntime): boolean {
        const now = this.#ctx.options.clock.now();
        const recent = runtime.recentStarts.filter(start => start > now - 1000);
        recent.push(now);
        runtime.recentStarts = recent;
        if (recent.length <= RUNAWAY_STARTS_PER_SECOND) {
            return true;
        }
        this.#planner.disable(
            runtime,
            new TaskSchedulerError(
                ErrorCode.RUNAWAY_TASK,
                `task "${runtime.task.name}" started more than ${RUNAWAY_STARTS_PER_SECOND} times in one second and was disabled`,
                { task: runtime.task.name }
            )
        );
        return false;
    }
}
