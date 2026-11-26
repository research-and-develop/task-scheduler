import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import { nextRunAt } from '../schedule/next-run.ts';
import type { ScheduleCursor } from '../schedule/types.ts';
import type { TaskRuntime } from '../task/registry.ts';
import type { SchedulerContext } from './context.ts';

/**
 * Decides when each scheduled task runs next and arms its timer.
 * The only place that calls `nextRunAt` or sets run timers.
 */
export class Planner {
    readonly #ctx: SchedulerContext;
    readonly #onDue: (runtime: TaskRuntime, scheduledFor: number) => void;

    constructor(ctx: SchedulerContext, onDue: (runtime: TaskRuntime, scheduledFor: number) => void) {
        this.#ctx = ctx;
        this.#onDue = onDue;
    }

    /**
     * Plans the next run of a scheduled task (no-op for dependent tasks, disabled tasks,
     * or when the scheduler isn't running).
     *
     * The search starts from max(now, previous scheduledFor), so the cursor only moves forward:
     * a timer that woke early can't produce the same run twice.
     */
    arm(runtime: TaskRuntime): void {
        const { task } = runtime;
        if (task.trigger.kind !== 'schedule' || runtime.status === 'disabled' || !this.#ctx.isRunning()) {
            return;
        }
        this.disarm(runtime);

        const { clock, random } = this.#ctx.options;
        const last = runtime.lastScheduledFor;
        const cursor: ScheduleCursor =
            last === undefined ? { after: clock.now() } : { after: Math.max(clock.now(), last), last };

        let next: number | null;
        try {
            next = nextRunAt(task.trigger.schedule, cursor, { random });
        } catch (error) {
            this.disable(runtime, error);
            return;
        }
        if (next === null) {
            runtime.status = 'done';
            this.#ctx.log('info', 'no more runs scheduled', task.name);
            return;
        }

        const at = next;
        runtime.nextRunAt = at;
        runtime.timer = clock.setTimer(at, () => {
            runtime.timer = undefined;
            runtime.nextRunAt = undefined;
            this.#onDue(runtime, at);
        });
        this.#ctx.events.emit('task:scheduled', { task: task.name, at: new Date(at) });
        this.#ctx.log('debug', `next run at ${new Date(at).toISOString()}`, task.name);
    }

    disarm(runtime: TaskRuntime): void {
        runtime.timer?.cancel();
        runtime.timer = undefined;
        runtime.nextRunAt = undefined;
    }

    disarmAll(): void {
        for (const runtime of this.#ctx.registry.all()) {
            this.disarm(runtime);
        }
    }

    /** Switches a task off and reports why. It stays visible in `list()` with status `disabled`. */
    disable(runtime: TaskRuntime, cause: unknown): void {
        this.disarm(runtime);
        runtime.status = 'disabled';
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
