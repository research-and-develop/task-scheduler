import type { RestoreSummary } from './persistence.ts';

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
