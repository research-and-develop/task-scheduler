import { ErrorCode, TaskSchedulerError } from '../errors.ts';

/**
 * - `idle`: created; tasks can be added; nothing runs yet.
 * - `running`: timers armed, runs start.
 * - `stopping`: no new runs; waiting for running ones to finish (then cancelling them).
 * - `stopped`: final. A stopped scheduler can't be started again; create a new one.
 */
export type SchedulerState = 'idle' | 'running' | 'stopping' | 'stopped';

/** The scheduler's state machine, plus the signal that cancels runs on stop. */
export class Lifecycle {
    #state: SchedulerState = 'idle';
    readonly #cancelRuns = new AbortController();

    get state(): SchedulerState {
        return this.#state;
    }

    get running(): boolean {
        return this.#state === 'running';
    }

    /** Aborted when stop() gives up waiting; every in-progress run listens to it. */
    get cancelSignal(): AbortSignal {
        return this.#cancelRuns.signal;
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

    cancelRuns(): void {
        this.#cancelRuns.abort();
    }

    toStopped(): void {
        this.#state = 'stopped';
    }
}
