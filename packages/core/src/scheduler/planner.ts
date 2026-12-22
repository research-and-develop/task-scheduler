import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import { nextRunAt } from '../schedule/next-run.ts';
import type { ScheduleCursor } from '../schedule/types.ts';
import type { Timer } from '../time/clock.ts';
import type { SchedulerContext } from './context.ts';
import type { TaskRuntime } from './runtime.ts';

/**
 * Decides when each scheduled task runs next and arms its timer.
 * The only place that calls `nextRunAt` or sets run timers (schedule and retry timers).
 */
export class Planner {
    readonly #ctx: SchedulerContext;
    readonly #onDue: (runtime: TaskRuntime, scheduledFor: number) => void;

    constructor(ctx: SchedulerContext, onDue: (runtime: TaskRuntime, scheduledFor: number) => void) {
        this.#ctx = ctx;
        this.#onDue = onDue;
    }

    /**
     * Plans the next run of a scheduled task (no-op for dependent, disabled, paused or removed tasks,
     * or when the scheduler isn't running).
     *
     * The search starts from max(now, previous scheduledFor), so the cursor only moves forward:
     * a timer that woke early can't produce the same run twice.
     *
     * When the timer fires, `every` schedules wait for the run to finish before being planned
     * again (they count from the end of a run); all other kinds are planned again right away,
     * so a slow run doesn't shift them and a tick during a run meets the task's `overlap` rule.
     *
     * Each firing counts as an occurrence (for `times`), before the next run is planned. With
     * `times: n`, the n-th firing leaves the task `done` while that run may still be in progress;
     * an `every` schedule finds that out when the run ends and it is planned again.
     *
     * After a stall (a sleep, a blocked event loop), another scheduler may have taken over the store, so a due run
     * waits until the lease is renewed, and nothing about the task changes before that. If the lease is lost, the
     * run is dropped, and the next holder finds it missed. Only runs started by a timer wait: those are the ones that
     * fire late. A `trigger()` is decided now, and runs started by the end of another one can't wait mid-way.
     *
     * `countdownFrom`: after a restart, where an `every` schedule's countdown started (the end of its last
     * run), so it continues instead of starting over. Only for that first plan.
     */
    arm(runtime: TaskRuntime, countdownFrom?: number): void {
        const { task } = runtime;
        if (
            task.trigger.kind !== 'schedule' ||
            runtime.disabled ||
            runtime.state.paused !== undefined ||
            runtime.removed ||
            !this.#ctx.isRunning()
        ) {
            return;
        }
        const { schedule } = task.trigger;
        this.disarm(runtime);

        const { clock, random } = this.#ctx.options;
        const { lastScheduledFor: last, occurrences: count } = runtime.state;
        const cursor: ScheduleCursor =
            countdownFrom !== undefined
                ? { after: countdownFrom, count }
                : last === undefined
                  ? { after: clock.now(), count }
                  : { after: Math.max(clock.now(), last), last, count };

        let next: number | null;
        try {
            next = nextRunAt(schedule, cursor, { random });
        } catch (error) {
            this.disable(runtime, error);
            return;
        }
        if (next === null) {
            runtime.done = true;
            this.#ctx.log('info', 'no more runs scheduled', task.name);
            return;
        }

        const at = next;
        runtime.done = false;
        runtime.nextRunAt = at;
        const due = () => {
            // Paused, removed, changed, planned again or stopped while it waited for the lease.
            if (runtime.timer !== timer) return;
            runtime.timer = undefined;
            runtime.nextRunAt = undefined;
            runtime.state.lastScheduledFor = at;
            runtime.state.occurrences++;
            // Whatever happens to the run, this occurrence was dealt with. One a late timer jumped over isn't made up.
            runtime.state.coveredUntil = Math.max(at, clock.now());
            this.#ctx.persist.touch();
            this.#onDue(runtime, at);
            if (schedule.kind !== 'interval') {
                this.arm(runtime);
            }
        };
        const timer = clock.setTimer(at, () => this.#ctx.persist.whenFresh(due));
        runtime.timer = timer;
        this.#ctx.events.emit('task:scheduled', { task: task.name, at: new Date(at) });
        this.#ctx.log('debug', `next run at ${new Date(at).toISOString()}`, task.name);
    }

    disarm(runtime: TaskRuntime): void {
        runtime.timer?.cancel();
        runtime.timer = undefined;
        runtime.nextRunAt = undefined;
    }

    /**
     * Arms the timer for a retry, which waits for the lease like a due run: `onDue` must check that the retry is still
     * wanted. Kept here so this stays the only module that arms run timers.
     */
    setRetryTimer(at: number, onDue: () => void): Timer {
        return this.#ctx.options.clock.setTimer(at, () => this.#ctx.persist.whenFresh(onDue));
    }

    disarmAll(): void {
        for (const runtime of this.#ctx.registry.all()) {
            this.disarm(runtime);
        }
    }

    /** Switches a task off and reports why. It stays visible in `list()` with status `disabled`. */
    disable(runtime: TaskRuntime, cause: unknown): void {
        this.disarm(runtime);
        runtime.disabled = true;
        const name = runtime.task.name;
        const error =
            cause instanceof TaskSchedulerError && cause.task === name
                ? cause
                : new TaskSchedulerError(
                      cause instanceof TaskSchedulerError ? cause.code : ErrorCode.INTERNAL,
                      `task "${name}" was disabled: ${cause instanceof Error ? cause.message : String(cause)}`,
                      { task: name, cause }
                  );
        this.#ctx.reportError(error, name);
    }
}
