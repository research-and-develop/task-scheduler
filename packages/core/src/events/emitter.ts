type Listener<Args extends unknown[]> = (...args: Args) => unknown;

/**
 * A small typed event emitter. Unlike node:events it never throws from `emit`:
 * a listener that throws (or returns a rejected promise) is reported to `onListenerError`
 * and the remaining listeners still run.
 */
export class TypedEmitter<Events extends { [K in keyof Events]: unknown[] }> {
    readonly #listeners = new Map<keyof Events, Set<Listener<never[]>>>();
    readonly #onListenerError: (error: unknown, event: keyof Events) => void;

    constructor(onListenerError: (error: unknown, event: keyof Events) => void) {
        this.#onListenerError = onListenerError;
    }

    /** Subscribes and returns a function that unsubscribes. */
    on<E extends keyof Events>(event: E, listener: Listener<Events[E]>): () => void {
        let set = this.#listeners.get(event);
        if (set === undefined) {
            set = new Set();
            this.#listeners.set(event, set);
        }
        set.add(listener as Listener<never[]>);
        return () => {
            set.delete(listener as Listener<never[]>);
        };
    }

    emit<E extends keyof Events>(event: E, ...args: Events[E]): void {
        const set = this.#listeners.get(event);
        if (set === undefined) {
            return;
        }
        for (const listener of [...set]) {
            try {
                const result = (listener as Listener<Events[E]>)(...args);
                if (result instanceof Promise) {
                    result.catch(error => this.#onListenerError(error, event));
                }
            } catch (error) {
                this.#onListenerError(error, event);
            }
        }
    }
}
