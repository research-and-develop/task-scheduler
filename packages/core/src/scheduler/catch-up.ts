import { firstMissed } from '../schedule/missed.ts';
import type { Schedule, ScheduleCursor } from '../schedule/types.ts';
import type { TaskState } from '../task/task-state.ts';
import type { SchedulerContext } from './context.ts';
import type { Dispatcher } from './dispatcher.ts';
import { clearOccurrences, seedOccurrence } from './open-occurrences.ts';
import type { Planner } from './planner.ts';
import type { PendingRun, TaskRuntime } from './runtime.ts';

export interface ActivateDeps {
    readonly ctx: SchedulerContext;
    readonly planner: Planner;
    readonly dispatcher: Pick<Dispatcher, 'submit'>;
}

/**
 * What became of what a task owed at start:
 * - `made up`: a catch-up run makes it up;
 * - `skipped`: `catchUp: 'skip'`;
 * - `too old`: older than `catchUpWithin`;
 * - `cut short twice`: its catch-up run was cut short too, so it isn't tried again.
 */
export type MissedOutcome = 'made up' | 'skipped' | 'too old' | 'cut short twice';

/** One line of the start report's missed runs. */
export interface MissedRun {
    readonly task: string;
    /** The first missed (or cut short) occurrence, epoch ms; for `made up`, the one the catch-up run is for. */
    readonly since: number;
    readonly outcome: MissedOutcome;
    readonly interval: boolean;
}

/** What a restored task owes: occurrences it missed, or ones a stop or crash cut short. */
interface Owed {
    /** The earliest owed occurrence. */
    readonly since?: number;
    /** What `catchUp: 'once'` makes up: the earliest owed within `catchUpWithin`. */
    readonly makeUp?: number;
    /** `makeUp` covers a missed occurrence, which `times` hasn't counted yet. */
    readonly counts: boolean;
    /** An open occurrence whose catch-up run was cut short too. */
    readonly tried?: number;
    /** For an `every` schedule: where its countdown started. */
    readonly countdownFrom?: number;
}

const earliest = (a: number | undefined, b: number | undefined): number | undefined =>
    a === undefined ? b : b === undefined ? a : Math.min(a, b);

/** Where the search for missed occurrences starts: after the last one dealt with. */
function missedCursor(state: TaskState, after: number): ScheduleCursor {
    const { lastScheduledFor: last, occurrences: count } = state;
    return last === undefined ? { after, count } : { after, last, count };
}

/**
 * Where an `every` schedule's countdown started: the end of its last run (a manual one too, as while
 * running), or a later instant from which nothing was owed (a resume, a first start). A finish time
 * later than now means the clock went backwards; now is used instead, as for the stored times.
 */
function countdownStart(state: TaskState, coveredUntil: number, now: number): number {
    const finished = Date.parse(state.lastRun?.finishedAt ?? '');
    return Number.isFinite(finished) ? Math.max(Math.min(finished, now), coveredUntil) : coveredUntil;
}

/** Throws what `nextRunAt` throws (NO_NEXT_RUN). */
function findOwed(ctx: SchedulerContext, runtime: TaskRuntime, schedule: Schedule, coveredUntil: number, now: number): Owed {
    const { state, task } = runtime;
    const { openSince, catchUpTried } = state;
    // At most one catch-up per occurrence, so a run that crashes the process can't put it in a restart loop.
    const tried = openSince !== undefined && catchUpTried !== undefined && openSince <= catchUpTried ? openSince : undefined;
    const open = tried === undefined ? openSince : undefined;
    const env = { random: ctx.options.random };
    const interval = schedule.kind === 'interval';
    // An `every` schedule is missed when its countdown ran out while stopped.
    const countdownFrom = interval ? countdownStart(state, coveredUntil, now) : undefined;
    const cursor = missedCursor(state, countdownFrom ?? coveredUntil);
    const missed = firstMissed(schedule, cursor, now, env);
    const withinMs = task.catchUpWithinMs;
    const recentFrom = withinMs === undefined ? -Infinity : now - withinMs;
    let recent = missed;
    if (missed !== null && missed < recentFrom) {
        // An old miss mustn't hide a recent one: search again from the start of catchUpWithin, inclusive.
        // A countdown runs out once, so an `every` schedule has no later miss.
        recent = interval ? null : firstMissed(schedule, { ...cursor, after: recentFrom - 1 }, now, env);
    }
    const recentOpen = open !== undefined && open >= recentFrom ? open : undefined;
    const makeUp = earliest(recentOpen, recent ?? undefined);
    const since = earliest(open, missed ?? undefined);
    return {
        counts: recent !== null,
        ...(tried === undefined ? {} : { tried }),
        ...(makeUp === undefined ? {} : { makeUp }),
        ...(since === undefined ? {} : { since }),
        ...(countdownFrom === undefined ? {} : { countdownFrom })
    };
}

/**
 * Starts a scheduled task's life, at `start()` or when added to a running scheduler. First the catch-up
 * decision, for a task with restored state: what it missed while the scheduler wasn't running, and
 * occurrences a stop or crash cut short, are made up by one catch-up run (`catchUp: 'once'`, within
 * `catchUpWithin`) or reported. Then the startup run (`runOnStart`), and planning.
 *
 * - A catch-up run replaces the startup run, and planning waits until it starts (see `startedCatchUp`).
 * - With nothing owed, an `every` schedule's countdown continues from the end of its last run.
 * - A startup run makes reporting what was skipped pointless: it runs anyway.
 * - An `every` schedule that runs at start is planned when that run finishes.
 * - The startup run ignores `from` and `times` but not `until`: once that has passed, it is left out.
 *
 * Paused tasks are left alone: time spent paused is never missed. Returns the start report's lines.
 */
export function activate(deps: ActivateDeps, runtime: TaskRuntime): MissedRun[] {
    const { ctx, planner, dispatcher } = deps;
    const { task, state } = runtime;
    const { trigger } = task;
    if (trigger.kind !== 'schedule') return [];
    seedOccurrence(runtime);
    if (state.paused !== undefined) return [];
    const { schedule } = trigger;
    const now = ctx.options.clock.now();
    let owed: Owed = { counts: false };
    if (state.coveredUntil !== undefined) {
        try {
            owed = findOwed(ctx, runtime, schedule, state.coveredUntil, now);
        } catch (error) {
            planner.disable(runtime, error);
            return [];
        }
    }
    const line = (since: number, outcome: MissedOutcome): MissedRun => ({
        task: task.name,
        since,
        outcome,
        interval: schedule.kind === 'interval'
    });
    const report: MissedRun[] = owed.tried === undefined ? [] : [line(owed.tried, 'cut short twice')];

    if (task.catchUp === 'once' && owed.makeUp !== undefined) {
        clearOccurrences(ctx, runtime);
        dispatcher.submit(runtime, {
            trigger: 'catch-up',
            scheduledFor: owed.makeUp,
            occurrence: owed.makeUp,
            countsTowardTimes: owed.counts,
            parents: [],
            input: undefined,
            attempt: 1
        });
        reportSkipped(ctx, task.name, report);
        return [...report, line(owed.makeUp, 'made up')];
    }

    const ended = schedule.kind !== 'once' && schedule.until !== undefined && now > schedule.until;
    const startup = trigger.runOnStart && !ended;
    if (owed.since !== undefined && !startup) {
        report.push(line(owed.since, task.catchUp === 'once' ? 'too old' : 'skipped'));
    }
    const owing = owed.since !== undefined || owed.tried !== undefined;
    if (state.coveredUntil === undefined || owing) {
        // A first start owes nothing from before now; otherwise what was owed is now reported, or the startup run's.
        state.coveredUntil = now;
    }
    if (state.openSince !== undefined) clearOccurrences(ctx, runtime);
    reportSkipped(ctx, task.name, report);
    if (startup) {
        dispatcher.submit(runtime, { trigger: 'startup', scheduledFor: now, parents: [], input: undefined, attempt: 1 });
    }
    if (!(startup && schedule.kind === 'interval')) {
        // Nothing owed: an `every` countdown carries on from where it started, rather than from now.
        planner.arm(runtime, owing ? undefined : owed.countdownFrom);
    }
    return report;
}

/** `run:skipped` (reason `missed`) once per task that had something it doesn't make up. Logged by the report, not here. */
function reportSkipped(ctx: SchedulerContext, task: string, report: readonly MissedRun[]): void {
    if (report.some(run => run.outcome !== 'made up')) {
        ctx.events.emit('run:skipped', { task, reason: 'missed', trigger: 'schedule' });
    }
}

/**
 * The first attempt of a catch-up run starts: the occurrence is dealt with. Everything up to now is
 * covered, `times` counts it if it was missed, `lastScheduledFor` moves forward (never back, so a window
 * that already ran isn't run again), and it is marked tried, so a crash during it can't make it up again.
 * Then the task is planned; an `every` schedule is planned when the run ends, as after a startup run.
 */
export function startedCatchUp(ctx: SchedulerContext, planner: Planner, runtime: TaskRuntime, run: PendingRun): void {
    if (run.trigger !== 'catch-up' || run.attempt !== 1) return;
    const { state } = runtime;
    state.coveredUntil = ctx.options.clock.now();
    if (run.countsTowardTimes === true) state.occurrences++;
    state.lastScheduledFor = Math.max(state.lastScheduledFor ?? run.scheduledFor, run.scheduledFor);
    state.catchUpTried = run.scheduledFor;
    ctx.persist.touch();
    const { trigger } = runtime.task;
    if (!(trigger.kind === 'schedule' && trigger.schedule.kind === 'interval')) {
        planner.arm(runtime);
    }
}
