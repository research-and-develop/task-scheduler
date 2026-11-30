import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { SkipReason } from '../events/event-map.ts';
import type { Executor } from '../execute/executor.ts';
import { runTask, type FinishedRun } from '../run/run-task.ts';
import type { SchedulerContext } from './context.ts';
import type { Planner } from './planner.ts';
import { pauseTask } from './pause.ts';
import { MAX_QUEUED_RUNS, RUNAWAY_STARTS_PER_SECOND, skipMessage, withinRate } from './run-guards.ts';
import { isBusy, isRetry, type PendingRun, type TaskRuntime } from './runtime.ts';
import { endSequence } from './sequence.ts';
import { nothingPending, SettledWaiters } from './settled.ts';
import { abandonRetries, abandonRetry, settleRun, type SettleDeps } from './settle.ts';
import { Slots } from './slots.ts';

interface Waiter {
    readonly runtime: TaskRuntime;
    readonly run: PendingRun;
    start(): void;
}

/**
 * Turns requests for runs into attempts: applies pause and overlap rules and the concurrency limit,
 * starts attempts, and hands finished ones to `settleRun`. Runs are started, never awaited
 * recursively, so a chain of dependent tasks can't build up a call stack or re-enter itself.
 */
export class Dispatcher {
    readonly #ctx: SchedulerContext;
    readonly #planner: Planner;
    readonly #executor: Executor;
    readonly #slots: Slots<Waiter>;
    readonly #settle: SettleDeps;
    readonly #inFlight = new Set<Promise<void>>();
    readonly #controllers = new Map<string, { readonly controller: AbortController; readonly task: string }>();
    /** `settled()` waiters. `#controllers` counts attempts in progress synchronously, a removed task's last one included. */
    readonly waiters = new SettledWaiters(() => nothingPending(this.#ctx, this.#controllers.size));

    constructor(ctx: SchedulerContext, planner: Planner, executor: Executor, maxConcurrent: number) {
        this.#ctx = ctx;
        this.#planner = planner;
        this.#executor = executor;
        this.#slots = new Slots(maxConcurrent);
        this.#settle = {
            ctx,
            planner,
            submit: (runtime, run) => this.submit(runtime, run),
            start: (runtime, run) => this.#start(runtime, run),
            skip: (runtime, run, reason) => this.#skip(runtime, run, reason),
            pause: (runtime, reason) => void pauseTask({ ctx, planner, dispatcher: this }, runtime, reason),
            poke: () => this.waiters.poke()
        };
    }

    /** Number of attempts in progress. */
    get active(): number {
        return this.#inFlight.size;
    }

    /** Asks for a run. Drops it if the scheduler isn't running, then applies pause and the task's `overlap`. */
    submit(runtime: TaskRuntime, run: PendingRun): void {
        if (!this.#ctx.isRunning() || runtime.disabled || runtime.removed) {
            run.settled?.(null);
            return;
        }
        if (runtime.state.paused !== undefined && run.trigger !== 'manual') {
            this.#skip(runtime, run, 'paused');
            return;
        }
        if (isBusy(runtime)) {
            const { overlap } = runtime.task;
            if (overlap === 'skip') {
                this.#skip(runtime, run, 'overlap');
                return;
            }
            if (overlap === 'queue') {
                if (runtime.queue.length >= MAX_QUEUED_RUNS) {
                    this.#skip(runtime, run, 'queue-full');
                } else {
                    runtime.queue.push(run);
                }
                return;
            }
        }
        this.#start(runtime, run);
    }

    /** Aborts one attempt in progress. Returns false if there is none with that id. */
    cancel(runId: string): boolean {
        const entry = this.#controllers.get(runId);
        entry?.controller.abort(
            new TaskSchedulerError(ErrorCode.CANCELLED, 'the run was cancelled by request', { task: entry.task })
        );
        return entry !== undefined;
    }

    /** Aborts every attempt in progress (the end of `stop()`'s grace period). */
    cancelAll(): void {
        for (const { controller, task } of this.#controllers.values()) {
            controller.abort(
                new TaskSchedulerError(ErrorCode.CANCELLED, 'the scheduler stopped before the run finished', { task })
            );
        }
    }

    /**
     * Forgets a task's runs that haven't started: its queue, runs waiting for a slot and pending retries.
     * With a reason, each dropped run is reported as skipped. A dropped retry isn't skipped: its sequence
     * ends with the attempt that failed, whether it was waiting for its timer or for a slot.
     * `keepRetries` (an `update()` of the trigger) leaves retries, wherever they wait, as they are.
     */
    dropPending(runtime: TaskRuntime, reason?: SkipReason, keepRetries = false): void {
        const waiting = this.#slots
            .drop(waiter => waiter.runtime === runtime && !(keepRetries && isRetry(waiter.run)))
            .map(waiter => waiter.run);
        runtime.waiting -= waiting.length;
        const dropped = [...runtime.queue.splice(0), ...waiting];
        // After the queue is empty, so ending a retried sequence can't start a queued run.
        if (!keepRetries) abandonRetries(this.#settle, runtime);
        for (const run of dropped) {
            if (reason === undefined || isRetry(run)) {
                this.#endUnstarted(runtime, run);
            } else {
                this.#skip(runtime, run, reason);
            }
        }
        this.waiters.poke();
    }

    /** Resolves once no attempts are in progress (including ones that start while waiting). */
    async drain(): Promise<void> {
        while (this.#inFlight.size > 0) {
            await Promise.allSettled([...this.#inFlight]);
        }
    }

    #skip(runtime: TaskRuntime, run: PendingRun, reason: SkipReason): void {
        this.#ctx.events.emit('run:skipped', {
            task: runtime.task.name,
            reason,
            trigger: run.trigger,
            ...(run.parents.length === 0 ? {} : { parentRunIds: run.parents.map(parent => parent.record.id) })
        });
        const { level, message } = skipMessage(reason, run.trigger);
        this.#ctx.log(level, message, runtime.task.name);
        run.settled?.(null);
        this.waiters.poke();
    }

    /**
     * Ends a run request that never started: a retry ends its sequence (abandoned) with the attempt
     * that failed; anything else had no sequence.
     */
    #endUnstarted(runtime: TaskRuntime, run: PendingRun): void {
        if (isRetry(run)) {
            abandonRetry(this.#settle, runtime, run);
        } else {
            endSequence(this.#settle, runtime, run, null, 'abandoned');
        }
    }

    /** Starts an attempt once a slot is free, without the overlap check (used for retries and queued runs). */
    #start(runtime: TaskRuntime, run: PendingRun): void {
        if (!withinRate(runtime, this.#ctx.options.clock.now())) {
            this.#tripRunawayGuard(runtime);
            this.#endUnstarted(runtime, run);
            return;
        }
        runtime.waiting++;
        this.#slots.acquire({
            runtime,
            run,
            start: () => {
                runtime.waiting--;
                this.#launch(runtime, run);
            }
        });
    }

    #launch(runtime: TaskRuntime, run: PendingRun): void {
        runtime.active++;
        const id = this.#ctx.options.createId();
        const controller = new AbortController();
        this.#controllers.set(id, { controller, task: runtime.task.name });
        const attempt = this.#execute(runtime, run, id, controller.signal).finally(() => {
            this.#inFlight.delete(attempt);
        });
        this.#inFlight.add(attempt);
    }

    async #execute(runtime: TaskRuntime, run: PendingRun, id: string, cancelSignal: AbortSignal): Promise<void> {
        // The definition as of now: a later change to the task applies from its next attempt.
        const { task } = runtime;
        const { events, options } = this.#ctx;
        const { trigger, attempt, scheduledFor, parents, input } = run;
        const args = run.args === undefined ? task.args : run.args.value;
        let finished: FinishedRun | undefined;
        try {
            finished = await runTask(
                { task, id, trigger, attempt, scheduledFor, parents, input, args },
                {
                    clock: options.clock,
                    executor: this.#executor,
                    cancelSignal,
                    writeLog: async entry => {
                        events.emit('run:log', { task: task.name, runId: entry.runId ?? '', entry });
                        await this.#ctx.writeLog(entry);
                    },
                    onStart: record => {
                        events.emit('run:started', record);
                        this.#ctx.log('debug', `run ${record.id} started (${run.trigger}, attempt ${run.attempt})`, task.name);
                    }
                }
            );
        } catch (error) {
            // runTask never throws; if it somehow did, keep the task alive.
            this.#ctx.reportError(error, task.name);
        } finally {
            this.#controllers.delete(id);
            runtime.active--;
        }
        try {
            if (finished === undefined) {
                endSequence(this.#settle, runtime, run, null, 'abandoned');
                // Keep an `every` task alive; its next run is normally planned from a finished one.
                this.#planner.arm(runtime);
            } else {
                settleRun(this.#settle, runtime, run, finished);
            }
        } finally {
            this.#slots.release();
            this.waiters.poke();
        }
    }

    /** Far more starts per second than any schedule allows means a bug: disable the task and drop its pending runs. */
    #tripRunawayGuard(runtime: TaskRuntime): void {
        this.#planner.disable(
            runtime,
            new TaskSchedulerError(
                ErrorCode.RUNAWAY_TASK,
                `task "${runtime.task.name}" started more than ${RUNAWAY_STARTS_PER_SECOND} times in one second and was disabled`,
                { task: runtime.task.name }
            )
        );
        this.dropPending(runtime);
    }
}
