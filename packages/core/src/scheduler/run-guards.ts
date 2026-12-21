import type { SkipReason } from '../events/event-map.ts';
import type { LogLevel } from '../log/logger.ts';
import type { TaskRuntime } from './runtime.ts';

/** More starts than this within one second means something is looping; the task gets disabled. */
export const RUNAWAY_STARTS_PER_SECOND = 1000;
/** `overlap: 'queue'` keeps at most this many runs waiting per task; later ones are skipped (`queue-full`). */
export const MAX_QUEUED_RUNS = 100;

const SKIP_REASONS: Readonly<Record<SkipReason, string>> = {
    overlap: 'the previous run is still in progress',
    'queue-full': `${MAX_QUEUED_RUNS} runs are already queued`,
    paused: 'the task is paused',
    'parent-failed': 'a parent run did not succeed',
    updated: "update() changed the task's trigger",
    missed: "it came due while the scheduler wasn't running"
};

/** The log line for a skipped run: a warning when work was lost to load, debug when it was expected. */
export function skipMessage(reason: SkipReason, trigger: string): { level: LogLevel; message: string } {
    return {
        level: reason === 'overlap' || reason === 'queue-full' ? 'warn' : 'debug',
        message: `skipped a ${trigger} run: ${SKIP_REASONS[reason]}`
    };
}

/**
 * Counts an attempt start for the runaway guard. False means the task started far more often in
 * the last second than any schedule allows, which only a bug can cause; the caller disables it.
 */
export function withinRate(runtime: TaskRuntime, now: number): boolean {
    const recent = runtime.recentStarts.filter(start => start > now - 1000);
    recent.push(now);
    runtime.recentStarts = recent;
    return recent.length <= RUNAWAY_STARTS_PER_SECOND;
}
