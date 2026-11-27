/** Something waiting for a slot. `start` is called once a slot is taken for it. */
export interface SlotWaiter {
    start(): void;
}

/**
 * `maxConcurrent`: at most `limit` attempts in progress across the scheduler.
 * Requests over the limit wait in first-in, first-out order; nothing is skipped.
 */
export class Slots<W extends SlotWaiter = SlotWaiter> {
    readonly #limit: number;
    #used = 0;
    readonly #waiting: W[] = [];

    constructor(limit: number) {
        this.#limit = limit;
    }

    /** Takes a slot and starts the waiter now if one is free, otherwise queues it. */
    acquire(waiter: W): void {
        if (this.#used < this.#limit) {
            this.#used++;
            waiter.start();
        } else {
            this.#waiting.push(waiter);
        }
    }

    /** Frees a slot and hands it to the longest-waiting request, if any. */
    release(): void {
        const next = this.#waiting.shift();
        if (next === undefined) {
            this.#used--;
        } else {
            next.start();
        }
    }

    /** Removes the waiters that match and returns them; the caller decides what dropping them means. */
    drop(matches: (waiter: W) => boolean): W[] {
        const dropped = this.#waiting.filter(matches);
        const kept = this.#waiting.filter(waiter => !matches(waiter));
        this.#waiting.splice(0, this.#waiting.length, ...kept);
        return dropped;
    }
}
