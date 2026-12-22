/**
 * Blocks the thread for `ms`: for the few milliseconds a synchronous store waits for a file another process has
 * open. Everything that can wait asynchronously uses the clock instead.
 */
export function sleepSync(ms: number): void {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
