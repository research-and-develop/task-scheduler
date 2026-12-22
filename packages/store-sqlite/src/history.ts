import {
    ErrorCode,
    TaskSchedulerError,
    type RunRecord,
    type StorePage,
    type StoreQuery
} from '@research-and-develop/task-scheduler';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { TABLES } from './migrations.ts';

/** `s:<seq>`: the runs recorded before row seq. */
const CURSOR = /^s:(\d{1,15})$/;

/** SQLite caps the parameters of a statement (32,766). A longer list of tasks goes in as one JSON array. */
const MAX_TASK_PARAMS = 500;

/** Inserts the run and deletes the task's rows beyond the newest `limit`. Runs inside the caller's transaction. */
export function insertRun(db: DatabaseSync, run: RunRecord, limit: number): void {
    const started = Date.parse(run.startedAt);
    db.prepare(`INSERT INTO ${TABLES.runs} (task, outcome, trigger, started_ms, record) VALUES (?, ?, ?, ?, ?)`).run(
        run.task,
        run.outcome ?? null,
        run.trigger,
        Number.isFinite(started) ? started : null,
        JSON.stringify(run)
    );
    db.prepare(
        `DELETE FROM ${TABLES.runs} WHERE task = ? AND seq <= (SELECT seq FROM ${TABLES.runs} WHERE task = ? ORDER BY seq DESC LIMIT 1 OFFSET ?)`
    ).run(run.task, run.task, limit);
}

/** The record in a row, or undefined if it isn't one (a damaged row): `id`, `task` and `startedAt` are all it needs. */
function parseRecord(text: string): RunRecord | undefined {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return undefined;
    }
    if (typeof value !== 'object' || value === null) return undefined;
    const { id, task, startedAt } = value as Record<string, unknown>;
    return typeof id === 'string' && typeof task === 'string' && typeof startedAt === 'string' ? (value as RunRecord) : undefined;
}

/**
 * Matching runs, newest recorded first, through the `(task, seq)` and `(started_ms)` indexes. Rows that hold no
 * run record are skipped, and more rows read in their place, so a page is only short when there are no more runs.
 */
export function selectRuns(db: DatabaseSync, query: StoreQuery): StorePage {
    if (query.tasks !== undefined && query.tasks.length === 0) return { runs: [] };
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    const add = (clause: string, ...values: SQLInputValue[]) => {
        where.push(clause);
        params.push(...values);
    };
    if (query.tasks !== undefined) {
        if (query.tasks.length <= MAX_TASK_PARAMS) add(`task IN (${query.tasks.map(() => '?').join(', ')})`, ...query.tasks);
        else add('task IN (SELECT value FROM json_each(?))', JSON.stringify(query.tasks));
    }
    if (query.outcome !== undefined) add('outcome = ?', query.outcome);
    if (query.trigger !== undefined) add('trigger = ?', query.trigger);
    if (query.since !== undefined) add('started_ms >= ?', query.since);
    if (query.before !== undefined) add('started_ms < ?', query.before);
    add('seq < ?');
    const select = db.prepare(`SELECT seq, record FROM ${TABLES.runs} WHERE ${where.join(' AND ')} ORDER BY seq DESC LIMIT ?`);
    // One run more than asked tells whether older matching runs exist.
    const wanted = query.limit + 1;
    const found: { seq: number; run: RunRecord }[] = [];
    let before = query.cursor === undefined ? Number.MAX_SAFE_INTEGER : readCursor(query.cursor);
    let more = true;
    while (more && found.length < wanted) {
        const rows = select.all(...params, before, wanted) as { seq: number; record: string }[];
        for (const { seq, record } of rows) {
            const run = parseRecord(record);
            if (run !== undefined) found.push({ seq, run });
            before = seq;
        }
        more = rows.length === wanted;
    }
    const page = found.slice(0, query.limit);
    const last = page.at(-1);
    return {
        runs: page.map(({ run }) => run),
        ...(found.length > query.limit && last !== undefined ? { next: `s:${last.seq}` } : {})
    };
}

function readCursor(cursor: string): number {
    const match = CURSOR.exec(cursor);
    if (match === null) {
        throw new TaskSchedulerError(
            ErrorCode.INVALID_ARGUMENT,
            `history(): ${JSON.stringify(cursor)} isn't a cursor from this store; pass the "next" of a previous page`
        );
    }
    return Number(match[1]);
}
