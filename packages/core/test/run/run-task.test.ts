import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, TaskSchedulerError } from '../../src/errors.ts';
import { inProcessExecutor } from '../../src/execute/in-process.ts';
import type { LogEntry } from '../../src/log/logger.ts';
import { runTask, type RunDeps } from '../../src/run/run-task.ts';
import type { RunRecord } from '../../src/run/types.ts';
import { normalizeTask } from '../../src/task/normalize.ts';
import type { ActionContext, TaskDefinition } from '../../src/task/types.ts';
import { createFakeClock } from '../../src/testing.ts';
import { deferred } from '../helpers/scheduler.ts';

function setup(definition: Partial<TaskDefinition> & Pick<TaskDefinition, 'action'>) {
    const clock = createFakeClock(Date.UTC(2026, 0, 1));
    const stop = new AbortController();
    const logs: LogEntry[] = [];
    const started: RunRecord[] = [];
    const deps: RunDeps = {
        clock,
        executor: inProcessExecutor,
        cancelSignal: stop.signal,
        writeLog: async entry => void logs.push(entry),
        onStart: record => void started.push(record)
    };
    const task = normalizeTask({ name: 'job', schedule: { every: 1000 }, ...definition } as TaskDefinition);
    const run = () =>
        runTask(
            { task, id: 'run-1', trigger: 'schedule', attempt: 1, scheduledFor: clock.now() - 5, parents: [], input: undefined, args: task.args },
            deps
        );
    return { clock, stop, logs, started, task, run };
}

describe('runTask', () => {
    it('succeeds with the action result and a complete record', async () => {
        const { run, started } = setup({ action: () => ({ saved: 3 }), args: { x: 1 } });
        const finished = await run();
        expect(finished.result).toEqual({ saved: 3 });
        expect(finished.record).toMatchObject({
            id: 'run-1',
            task: 'job',
            trigger: 'schedule',
            attempt: 1,
            outcome: 'success',
            exitCode: 0,
            durationMs: 0,
            scheduledFor: '2025-12-31T23:59:59.995Z',
            startedAt: '2026-01-01T00:00:00.000Z',
            finishedAt: '2026-01-01T00:00:00.000Z'
        });
        expect(finished.record).not.toHaveProperty('error');
        expect(started).toEqual([expect.objectContaining({ id: 'run-1', startedAt: '2026-01-01T00:00:00.000Z' })]);
        expect(started[0]).not.toHaveProperty('outcome');
    });

    it('gives the action its context', async () => {
        let seen: ActionContext | undefined;
        const { run } = setup({ action: ctx => void (seen = ctx), args: { x: 1 }, group: 'g' });
        await run();
        expect(seen).toMatchObject({
            args: { x: 1 },
            input: undefined,
            task: { name: 'job', group: 'g' },
            run: { id: 'run-1', trigger: 'schedule' },
            chain: []
        });
        expect(seen!.signal.aborted).toBe(false);
        expect(Object.isFrozen(seen)).toBe(true);
    });

    it('fails on a throw (sync or async) and on a returned Error, keeping the exit code', async () => {
        for (const action of [
            () => {
                throw new Error('sync');
            },
            async () => {
                throw new Error('async');
            },
            () => Object.assign(new Error('returned'), { exitCode: 7 })
        ]) {
            const { record } = await setup({ action }).run();
            expect(record.outcome).toBe('failure');
            expect(record.error?.message).toMatch(/sync|async|returned/);
        }
        const { record } = await setup({ action: () => Object.assign(new Error('x'), { exitCode: 7 }) }).run();
        expect(record.exitCode).toBe(7);
    });

    it('times out on the injected clock, aborts the signal and ignores a late result', async () => {
        const release = deferred<string>();
        let signal: AbortSignal | undefined;
        const { run, clock } = setup({
            timeout: '10s',
            action: ctx => {
                signal = ctx.signal;
                return release.promise;
            }
        });
        const pending = run();
        await clock.advance('9s');
        expect(signal!.aborted).toBe(false);
        await clock.advance('1s');
        const finished = await pending;
        expect(signal!.aborted).toBe(true);
        expect(signal!.reason).toMatchObject({ code: ErrorCode.TIMEOUT });
        expect(finished.record).toMatchObject({ outcome: 'timeout', exitCode: 1, durationMs: 10_000 });
        expect(finished.record.error?.message).toMatch(/timeout of 10000 ms/);
        release.resolve('too late');
        await clock.flush();
        expect(finished.result).toBeUndefined();
    });

    it('cancels when the cancel signal fires, using its reason as the error', async () => {
        const { run, stop } = setup({ action: () => new Promise(() => {}) });
        const pending = run();
        stop.abort(new TaskSchedulerError(ErrorCode.CANCELLED, 'cancelled by request'));
        const { record } = await pending;
        expect(record).toMatchObject({ outcome: 'cancelled', error: { code: ErrorCode.CANCELLED, message: 'cancelled by request' } });
    });

    it('wraps a cancel reason that is not a scheduler error', async () => {
        const { run, stop } = setup({ action: () => new Promise(() => {}) });
        const pending = run();
        stop.abort();
        const { record } = await pending;
        expect(record).toMatchObject({ outcome: 'cancelled', error: { code: ErrorCode.CANCELLED, message: 'the run was cancelled' } });
    });

    it('cancels at once if the scheduler already stopped', async () => {
        const { run, stop } = setup({ action: () => new Promise(() => {}) });
        stop.abort();
        expect((await run()).record.outcome).toBe('cancelled');
    });

    it('ctx.log writes structured entries tagged with task and run', async () => {
        const { run, logs } = setup({
            action: async ctx => {
                await ctx.log('plain');
                await ctx.log({ level: 'warn', message: 'rate limit', meta: { type: 'telegram' } });
            }
        });
        await run();
        expect(logs).toEqual([
            expect.objectContaining({ level: 'info', message: 'plain', task: 'job', runId: 'run-1' }),
            expect.objectContaining({ level: 'warn', message: 'rate limit', meta: { type: 'telegram' } })
        ]);
        expect(logs[0]!.time).toBeInstanceOf(Date);
    });

    it('builds the chain from the parent run', async () => {
        let seen: ActionContext | undefined;
        const { task, clock } = setup({ action: ctx => void (seen = ctx) });
        const parentRecord = {
            id: 'parent-run',
            task: 'parent',
            trigger: 'schedule' as const,
            attempt: 1,
            scheduledFor: 'x',
            startedAt: 's',
            finishedAt: 'f',
            durationMs: 5,
            outcome: 'success' as const,
            exitCode: 0
        };
        const grand = { id: 'g', task: 'grand', startedAt: 's', finishedAt: 'f', durationMs: 1, outcome: 'success' as const, result: 'G' };
        const deps = {
            clock,
            executor: inProcessExecutor,
            cancelSignal: new AbortController().signal,
            writeLog: vi.fn(async () => {}),
            onStart: vi.fn()
        };
        const child = normalizeTask({ name: 'child', after: 'parent', action: ctx => void (seen = ctx) });
        const finished = await runTask(
            {
                task: child,
                id: 'child-run',
                trigger: 'dependency',
                attempt: 1,
                scheduledFor: clock.now(),
                parents: [{ record: parentRecord, result: 'P', chain: [grand] }],
                input: 'P',
                args: undefined
            },
            deps
        );
        expect(finished.record.parentRunIds).toEqual(['parent-run']);
        expect(seen!.input).toBe('P');
        expect(seen!.chain.map(link => [link.task, link.result])).toEqual([
            ['parent', 'P'],
            ['grand', 'G']
        ]);
    });
});
