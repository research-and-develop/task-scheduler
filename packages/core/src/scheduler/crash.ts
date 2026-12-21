/**
 * The key of a scheduler's hidden crash method, which `simulateCrash()` in `/testing` calls. A
 * registered symbol, so a scheduler from another copy of the package answers to it too.
 */
export const CRASH = Symbol.for('@research-and-develop/task-scheduler:simulate-crash');
