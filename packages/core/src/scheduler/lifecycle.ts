import { ErrorCode, TaskSchedulerError } from '../errors.ts';

/**
 * - `idle`: created; tasks can be added; nothing runs yet.
 * - `running`: timers armed, runs start.
 * - `stopping`: no new runs; waiting for running ones to finish (then cancelling them).
 * - `stopped`: final. A stopped scheduler can't be started again; create a new one.
 */
export type SchedulerState = 'idle' | 'running' | 'stopping' | 'stopped';

/** The scheduler's state machine. */
export class Lifecycle {
    #state: SchedulerState = 'idle';

    get state(): SchedulerState {
        return this.#state;
    }

    get running(): boolean {
        return this.#state === 'running';
    }

    toRunning(): void {
        if (this.#state !== 'idle') {
            throw new TaskSchedulerError(
                ErrorCode.INVALID_STATE,
                this.#state === 'running'
                    ? 'the scheduler is already running'
                    : `a ${this.#state} scheduler can't be started again; create a new one`
            );
        }
        this.#state = 'running';
    }

    /** Returns false if a stop is already underway or done. */
    toStopping(): boolean {
        if (this.#state === 'stopping' || this.#state === 'stopped') {
            return false;
        }
        this.#state = 'stopping';
        return true;
    }

    toStopped(): void {
        this.#state = 'stopped';
    }
}
