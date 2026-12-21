import type { LogLevel } from '../log/logger.ts';
import type { MissedOutcome, MissedRun } from './catch-up.ts';
import type { RestoreSummary } from './persistence.ts';

const OUTCOMES: Readonly<Record<MissedOutcome, string>> = {
    'made up': 'made up',
    skipped: 'skipped',
    'too old': 'older than catchUpWithin, skipped',
    'cut short twice': "its catch-up run was cut short too, so it isn't run again"
};

/** How long ago `then` was, roughly: `45s`, `12m`, `3h`, `2d`. */
export function ago(now: number, then: number): string {
    const seconds = Math.max(0, Math.round((now - then) / 1000));
    if (seconds < 120) return `${seconds}s`;
    if (seconds < 7200) return `${Math.round(seconds / 60)}m`;
    if (seconds < 172_800) return `${Math.round(seconds / 3600)}h`;
    return `${Math.round(seconds / 86_400)}d`;
}

/** The `info` line `start()` logs: how many tasks, and what was restored from where. */
export function startLine(tasks: number, now: number, summary: RestoreSummary | undefined): string {
    const started = `started with ${tasks} task(s)`;
    if (summary === undefined) return started;
    if (summary.lastSavedAt === undefined) return `${started}; first start with ${summary.location}, nothing restored`;
    const saved = `last saved ${new Date(summary.lastSavedAt).toISOString()}, ${ago(now, summary.lastSavedAt)} ago`;
    return `${started}; restored ${summary.restored} from ${summary.location} (${saved})`;
}

/**
 * The line about runs missed while the scheduler wasn't running: each task, its first missed time, and
 * what happened. A `warn` if a cron, window or one-off task missed something; `info` if only intervals did.
 */
export function missedLine(runs: readonly MissedRun[]): { level: LogLevel; message: string } | undefined {
    if (runs.length === 0) return undefined;
    const tasks = runs.map(run => `${run.task} since ${new Date(run.since).toISOString()} (${OUTCOMES[run.outcome]})`);
    return { level: runs.some(run => !run.interval) ? 'warn' : 'info', message: `missed runs: ${tasks.join('; ')}` };
}
