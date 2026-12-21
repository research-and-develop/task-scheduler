import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import { parseDuration } from '../time/duration.ts';

/**
 * What a task does at `start()` about runs it missed while the scheduler wasn't running:
 * - `skip` (default): nothing is made up; the start report and `run:skipped` (reason `missed`) say what was missed;
 * - `once`: one run (trigger `catch-up`) makes up everything missed.
 */
export type CatchUpPolicy = 'skip' | 'once';

const POLICIES: readonly CatchUpPolicy[] = ['skip', 'once'];

/** The catch-up options of a task, as `normalizeTask` keeps them: only what was given. */
export interface CatchUpOptions {
    readonly catchUp?: CatchUpPolicy;
    readonly catchUpWithinMs?: number;
}

function invalid(message: string, task: string): never {
    throw new TaskSchedulerError(ErrorCode.INVALID_TASK, message, { task });
}

/**
 * Reads `catchUp` and `catchUpWithin`. Both apply only to tasks with a `schedule`, and `catchUpWithin`
 * only with `catchUp: 'once'`. Throws INVALID_TASK.
 */
export function parseCatchUp(catchUp: unknown, within: unknown, scheduled: boolean, name: string): CatchUpOptions {
    if (catchUp === undefined && within === undefined) return {};
    if (!scheduled) {
        invalid(
            `"${catchUp === undefined ? 'catchUpWithin' : 'catchUp'}" only applies to tasks with a "schedule"; a task with ` +
                '"after" runs when its parent does, including a parent\'s catch-up run',
            name
        );
    }
    if (catchUp !== undefined && !POLICIES.includes(catchUp as CatchUpPolicy)) {
        invalid(`"catchUp" must be one of ${POLICIES.map(p => `"${p}"`).join(', ')}, got ${JSON.stringify(catchUp)}`, name);
    }
    if (within === undefined) return { catchUp: catchUp as CatchUpPolicy };
    if (catchUp !== 'once') {
        invalid('"catchUpWithin" limits what catchUp: "once" makes up; add catchUp: "once", or leave catchUpWithin out', name);
    }
    let ms: number;
    try {
        ms = parseDuration(within as Parameters<typeof parseDuration>[0], 'catchUpWithin');
    } catch (error) {
        invalid((error as Error).message, name);
    }
    if (ms < 1) invalid('"catchUpWithin" must be at least 1 millisecond', name);
    return { catchUp: 'once', catchUpWithinMs: ms };
}
