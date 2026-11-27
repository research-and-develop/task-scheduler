import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { SkipReason } from '../events/event-map.ts';
import type { Executor } from '../execute/executor.ts';
import { runTask, type FinishedRun } from '../run/run-task.ts';
import type { SchedulerContext } from './context.ts';
import type { Planner } from './planner.ts';
import { isBusy, type PendingRun, type TaskRuntime } from './runtime.ts';
import { abandonRetries, abandonWaitingRetry, settleRun, type SettleDeps } from './settle.ts';
import { Slots } from './slots.ts';

/** More starts than this within one second means something is looping; the task gets disabled. */
export const RUNAWAY_STARTS_PER_SECOND = 1000;
/** `overlap: 'queue'` keeps at most this many runs waiting per task; later ones are skipped (`queue-full`). */
export const MAX_QUEUED_RUNS = 100;

const SKIP_REASONS: Readonly<Record<SkipReason, string>> = {
    overlap: 'the previous run is still in progress',
    'queue-full': `${MAX_QUEUED_RUNS} runs are already queued`,
    paused: 'the task is paused',
    'parent-failed': 'a parent run did not succeed'
};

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
            skip: (runtime, run, reason) => this.#skip(runtime, run, reason)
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
        if (runtime.paused && run.trigger !== 'manual') {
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
     */
    dropPending(runtime: TaskRuntime, reason?: SkipReason): void {
        const waiting = this.#slots.drop(waiter => waiter.runtime === runtime).map(waiter => waiter.run);
        runtime.waiting -= waiting.length;
        const dropped = [...runtime.queue.splice(0), ...waiting];
        // After the queue is empty, so ending a retried sequence can't start a queued run.
        abandonRetries(this.#settle, runtime);
        for (const run of dropped) {
            if (run.previous !== undefined) {
                abandonWaitingRetry(this.#settle, runtime, run, run.previous);
            } else if (reason === undefined) {
                run.settled?.(null);
            } else {
                this.#skip(runtime, run, reason);
            }
        }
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
        const level = reason === 'overlap' || reason === 'queue-full' ? 'warn' : 'debug';
        this.#ctx.log(level, `skipped a ${run.trigger} run: ${SKIP_REASONS[reason]}`, runtime.task.name);
        run.settled?.(null);
    }

    /** Starts an attempt once a slot is free, without the overlap check (used for retries and queued runs). */
    #start(runtime: TaskRuntime, run: PendingRun): void {
        if (!this.#withinRate(runtime)) {
            run.settled?.(null);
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
        const { task } = runtime;
        const { events, options } = this.#ctx;
        let finished: FinishedRun | undefined;
        try {
            finished = await runTask(
                { task, id, trigger: run.trigger, attempt: run.attempt, scheduledFor: run.scheduledFor, parents: run.parents },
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
                run.settled?.(null);
                this.#planner.arm(runtime);
            } else {
                settleRun(this.#settle, runtime, run, finished);
            }
        } finally {
            this.#slots.release();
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
        this.dropPending(runtime);
        return false;
    }
}
