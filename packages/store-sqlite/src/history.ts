import {
    ErrorCode,
    TaskSchedulerError,
    type RunRecord,
    type StorePage,
    type StoreQuery
} from '@research-and-develop/task-scheduler';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { TABLES } from './schema.ts';

/** `s:<seq>`: the runs recorded before row seq. */
const CURSOR = /^s:(\d{1,15})$/;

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

/** Matching runs, newest recorded first, through the `(task, seq)` and `(started_ms)` indexes. */
export function selectRuns(db: DatabaseSync, query: StoreQuery): StorePage {
    if (query.tasks !== undefined && query.tasks.length === 0) return { runs: [] };
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    const add = (clause: string, ...values: SQLInputValue[]) => {
        where.push(clause);
        params.push(...values);
    };
    if (query.cursor !== undefined) add('seq < ?', readCursor(query.cursor));
    if (query.tasks !== undefined) add(`task IN (${query.tasks.map(() => '?').join(', ')})`, ...query.tasks);
    if (query.outcome !== undefined) add('outcome = ?', query.outcome);
    if (query.trigger !== undefined) add('trigger = ?', query.trigger);
    if (query.since !== undefined) add('started_ms >= ?', query.since);
    if (query.before !== undefined) add('started_ms < ?', query.before);
    const sql = `SELECT seq, record FROM ${TABLES.runs} ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY seq DESC LIMIT ?`;
    // One row more than asked tells whether older matching runs exist.
    const rows = db.prepare(sql).all(...params, query.limit + 1) as { seq: number; record: string }[];
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
        runs: page.map(row => JSON.parse(row.record) as RunRecord),
        ...(rows.length > query.limit && last !== undefined ? { next: `s:${last.seq}` } : {})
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
