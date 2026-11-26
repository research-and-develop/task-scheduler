/** Throws when an internal assumption is broken. Never use it for user input; that gets a TaskSchedulerError. */
export function invariant(condition: unknown, message: string): asserts condition {
    if (!condition) {
        throw new Error(`Invariant failed: ${message}`);
    }
}

/** Compile-time exhaustiveness check for discriminated unions. */
export function assertNever(value: never, message = 'Unexpected value'): never {
    throw new Error(`${message}: ${JSON.stringify(value)}`);
}
