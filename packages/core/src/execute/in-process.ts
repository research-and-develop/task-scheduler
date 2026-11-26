import { fromReturn, fromThrow } from '../run/outcome.ts';
import type { Executor } from './executor.ts';

/**
 * Calls the action in this process. Timeouts are cooperative: a synchronous, CPU-bound action
 * blocks the event loop (and the scheduler) until it returns.
 */
export const inProcessExecutor: Executor = {
    async execute({ task, context }) {
        try {
            return fromReturn(await task.action(context));
        } catch (error) {
            return fromThrow(error);
        }
    }
};
