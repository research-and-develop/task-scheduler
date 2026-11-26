import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { Executor } from '../execute/executor.ts';
import type { LogEntry } from '../log/logger.ts';
import type { ActionContext, LogInput, NormalizedTask } from '../task/types.ts';
import type { Clock } from '../time/clock.ts';
import { extendChain, type ChainLink } from './chain.ts';
import { fromThrow, toRunError, type ActionOutcome } from './outcome.ts';
import type { RunOutcome, RunRecord, RunSummary, RunTrigger } from './types.ts';

export interface RunRequest {
    readonly task: NormalizedTask;
    readonly trigger: RunTrigger;
    /** When the run was due, epoch ms. */
    readonly scheduledFor: number;
    /** The parent run, for `trigger: 'dependency'`. */
    readonly parent?: ChainLink;
}

export interface RunDeps {
    readonly clock: Clock;
    readonly createId: () => string;
    readonly executor: Executor;
    /** Aborted when the scheduler stops; cancels the run. */
    readonly stopSignal: AbortSignal;
    /** Delivers an entry from `ctx.log()`. Must not throw. */
    readonly writeLog: (entry: LogEntry) => Promise<void>;
    /** Called once the run has started, with the record so far. Must not throw. */
    readonly onStart: (record: RunRecord) => void;
}

export interface FinishedRun extends ChainLink {
    readonly record: RunRecord & Required<Pick<RunRecord, 'finishedAt' | 'durationMs' | 'outcome' | 'exitCode'>>;
}

type Interruption = { readonly outcome: 'timeout' | 'cancelled'; readonly error: TaskSchedulerError };

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Runs one attempt of a task, start to finish. Never throws: every way a run can end
 * (return, throw, returned Error, timeout, scheduler stop) produces a finished RunRecord.
 *
 * A timeout or stop aborts `ctx.signal` and ends the run right away; an action that ignores
 * the signal keeps running in the background, but its result is discarded.
 */
export async function runTask(request: RunRequest, deps: RunDeps): Promise<FinishedRun> {
    const { task, trigger, scheduledFor, parent } = request;
    const id = deps.createId();
    const startedAt = deps.clock.now();
    const chain: readonly RunSummary[] = parent === undefined ? Object.freeze([]) : extendChain(parent);

    const started: RunRecord = Object.freeze({
        id,
        task: task.name,
        trigger,
        ...(parent === undefined ? {} : { parentRunId: parent.record.id }),
        scheduledFor: iso(scheduledFor),
        startedAt: iso(startedAt)
    });
    deps.onStart(started);

    const controller = new AbortController();
    let interrupt!: (reason: Interruption) => void;
    const interrupted = new Promise<Interruption>(resolve => {
        interrupt = resolve;
    });
    const stop = (reason: Interruption) => {
        if (!controller.signal.aborted) {
            controller.abort(reason.error);
            interrupt(reason);
        }
    };

    const onSchedulerStop = () =>
        stop({
            outcome: 'cancelled',
            error: new TaskSchedulerError(ErrorCode.CANCELLED, 'the scheduler stopped before the run finished', {
                task: task.name
            })
        });
    deps.stopSignal.addEventListener('abort', onSchedulerStop, { once: true });
    if (deps.stopSignal.aborted) {
        onSchedulerStop();
    }

    const timeoutMs = task.timeoutMs;
    const timeoutTimer =
        timeoutMs === undefined
            ? undefined
            : deps.clock.setTimer(startedAt + timeoutMs, () =>
                  stop({
                      outcome: 'timeout',
                      error: new TaskSchedulerError(ErrorCode.TIMEOUT, `the run exceeded its timeout of ${timeoutMs} ms`, {
                          task: task.name
                      })
                  })
              );

    const context: ActionContext = Object.freeze({
        args: task.args,
        input: parent?.result,
        signal: controller.signal,
        task: Object.freeze(task.group === undefined ? { name: task.name } : { name: task.name, group: task.group }),
        run: Object.freeze({ id, trigger, scheduledFor: new Date(scheduledFor), startedAt: new Date(startedAt) }),
        chain,
        log: (entry: string | LogInput) => {
            const input: LogInput = typeof entry === 'string' ? { message: entry } : entry;
            return deps.writeLog({
                time: new Date(deps.clock.now()),
                level: input.level ?? 'info',
                message: String(input.message),
                task: task.name,
                runId: id,
                ...(input.meta === undefined ? {} : { meta: input.meta })
            });
        }
    });

    let outcome: RunOutcome;
    let exitCode: number;
    let error: Error | undefined;
    let result: unknown;
    try {
        const execution: Promise<ActionOutcome> = deps.executor.execute({ task, context }).catch(fromThrow);
        const ended = await Promise.race([
            execution.then(value => ({ interrupted: false as const, value })),
            interrupted.then(value => ({ interrupted: true as const, value }))
        ]);
        if (ended.interrupted) {
            ({ outcome, error } = ended.value);
            exitCode = 1;
        } else if (ended.value.ok) {
            outcome = 'success';
            exitCode = 0;
            result = ended.value.value;
        } else {
            outcome = 'failure';
            ({ error, exitCode } = ended.value);
        }
    } finally {
        timeoutTimer?.cancel();
        deps.stopSignal.removeEventListener('abort', onSchedulerStop);
    }

    const finishedAt = deps.clock.now();
    const record = Object.freeze({
        ...started,
        finishedAt: iso(finishedAt),
        durationMs: finishedAt - startedAt,
        outcome,
        exitCode,
        ...(error === undefined ? {} : { error: toRunError(error) })
    });
    return { record, result, chain };
}
