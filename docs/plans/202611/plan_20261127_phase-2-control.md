---
type: plan
title: Phase 2, control and reliability
status: done
created: 2026-11-27
updated: 2026-11-27
scope: packages/core
related: [../../../README.md, ../../../AGENTS.md]
---

# Phase 2: control and reliability

Phase 1 shipped the modular core: every schedule kind, `after` chains, timeouts, events, run history and the
fake clock. Phase 2 makes it something you can operate. Failed runs get retried, overlap and concurrency
are under control, tasks can be run, paused and removed at runtime, a task can wait for several others,
and schedules can say "the 1st of the month" or be written as cron strings.

Version stays `0.1.0`, still unreleased, so the API can still change without a major bump.
Every change goes into `CHANGELOG.md` under *unreleased*.

## Decisions

### Schedules

- **`daysOfMonth` (1–31) and `months` (1–12 or `Jan`–`Dec`)** are new cron-like fields. The default rule is the same
  as for the other fields: fields finer than the finest one given default to their minimum. `{ months: 'Jan' }` is
  Jan 1 at 00:00:00, and `{ daysOfMonth: 15 }` is the 15th of every month at midnight.
- **All fields must match (AND).** `{ days: 'Mon', daysOfMonth: '1-7' }` is the first Monday of the month. Classic
  cron uses OR when both day fields are restricted; that's documented as a difference.
- **A combination that can never happen fails at parse time**, not five years later. For example,
  `{ daysOfMonth: 31, months: 'Feb' }` throws a `ScheduleError`.
- **Cron strings come as `{ cron: '...' }`**, not a bare string, so `'5m'` can't be mistaken for one.
  - 5 fields (minute hour day-of-month month day-of-week; seconds are 0) or 6 fields (seconds first).
  - Names for months and days, `7` for Sunday, and the macros `@hourly @daily @weekly @monthly @yearly @annually`.
  - A cron string that restricts **both** day-of-month and day-of-week is rejected. Classic cron would match
    *either*, this scheduler would match *both*, so the error tells the user to write it in the object form.
- **Previewing schedules:**
  - `nextRuns(schedule, count, options)` returns the next `count` dates (at most 1000), using the same pure functions as the scheduler.
  - `describe(schedule)` returns a short English description: `"every 5 minutes"`, `"at 09:00 on Monday to Friday"`.

### Tasks

- **Fan-in: `after: ['a', 'b']`** runs the task once **every** listed parent has succeeded since its last run (a join).
  - `ctx.input` follows the shape of `after`. A string gives the parent's result; a list gives
    `{ a: resultA, b: resultB }`.
  - A parent's failure drops only that parent's pending success, and the child gets `run:skipped` with reason
    `parent-failed`.
  - `ctx.chain` lists the direct parents in `after` order, then their ancestors with duplicates removed.
  - `RunRecord.parentRunId` becomes `parentRunIds: string[]`.
- **Retries: `retry: { attempts, delay?, backoff?, maxDelay?, jitter? }`.**
  - `attempts` counts the first try, so `attempts: 3` means up to 2 retries. It must be 1–100.
  - Defaults: `delay: '1s'`, `backoff: 'exponential'` (delay × 2ⁿ⁻¹), `maxDelay: '1h'`, `jitter: false`.
    With `jitter: true` the delay is a random value between half the delay and the full delay.
  - Outcomes `failure` and `timeout` are retried. `cancelled` is not.
  - Each attempt is its own `RunRecord` with `attempt: 1, 2, …`. `run:retrying` announces the next attempt.
  - Children run after the final attempt, and only if it succeeded.
  - Retry timers are armed by the planner, the only module that arms run timers (rule 5).
- **Overlap: `overlap: 'skip' | 'queue' | 'allow'`** (default `skip`) decides what happens to a trigger that arrives while
  the task is busy. A task is busy while an attempt is running, a retry is waiting, or a run is waiting for a free slot.
  - `skip`: drop the trigger and emit `run:skipped` with reason `overlap`.
  - `queue`: run it after the current one. At most `MAX_QUEUED_RUNS` (100) triggers wait; any beyond that are skipped
    with reason `queue-full`.
  - `allow`: start another run alongside the current one.
- **Schedules now tick on time.** Cron, window and one-off schedules plan their next run as soon as the current one comes
  due, not when it finishes, so a slow run no longer shifts the schedule. A tick that lands during a run goes through the
  overlap rule. With the default `skip`, the visible change is a `run:skipped` event that Phase 1 didn't emit.
  `every` schedules still count from when the previous run finished.
- **`maxConcurrent`** is a scheduler option (default: unlimited) capping attempts in progress across all tasks. Runs over the cap
  wait in first-in, first-out order with status `queued`; they are not skipped.

### Runtime control

These methods are on the `Scheduler`:

| Method | Behaviour |
|---|---|
| `trigger(name)` | Runs the task now (`trigger: 'manual'`), even while it's paused, subject to `overlap`. Returns `Promise<RunRecord \| null>`: the final attempt's record, or `null` if the run was skipped or dropped by `stop()`. Rejects with `UNKNOWN_TASK`, or with `INVALID_STATE` if the scheduler isn't running or the task is disabled. |
| `pause(name)` / `resume(name)` | Pausing stops automatic runs: schedule, startup and dependency triggers are skipped with reason `paused`. It also cancels a pending retry, which ends that run sequence as failed, and drops queued triggers. A run that has already started finishes. Resuming plans the next run from *now*, so missed ticks are not caught up (catch-up is Phase 3). Pausing before `start()` works too. |
| `pauseGroup(group)` / `resumeGroup(group)` | The same for every task in a group. Returns the names of the tasks it affected. |
| `remove(name)` | Disarms the task and drops its queued triggers and pending retry. A running attempt finishes and is recorded. Refuses with `HAS_DEPENDENTS` while other tasks run `after` it. Its history stays in the store. |
| `cancel(runId)` | Aborts one running attempt. It ends as `cancelled` (with the reason "cancelled by request") and is not retried. Returns `false` if no such run is in progress. |

### Statuses, events, errors

- **`TaskStatus`:** `idle`, `queued`, `running`, `retrying`, `paused`, `done`, `disabled`. A snapshot works out the
  status from the runtime state, in that order of precedence: `disabled` beats `paused`, which beats `running`, `retrying`,
  `queued` and `done`.
- **`RunTrigger`** gains `manual`. **`RunRecord`** gains `attempt`, and **`ActionContext.run`** gains `attempt`.
- **Events:**
  - New: `task:paused`, `task:resumed`, `task:removed`, `run:retrying`.
  - `run:skipped` becomes `{ task, reason, trigger, parentRunId? }`, with
    `reason: 'overlap' | 'queue-full' | 'paused' | 'parent-failed'`.
- **Error codes:** `UNKNOWN_TASK` and `HAS_DEPENDENTS`.

### Module layout (rule 9: small modules, downward imports)

| File | What it does |
|---|---|
| `schedule/months.ts` | Parses `months` (names → numbers) |
| `schedule/cron-string.ts` | Turns a cron string into cron-like fields |
| `schedule/describe.ts` | `describe()` |
| `schedule/next-runs.ts` | `nextRuns()` |
| `task/retry.ts` | `parseRetry` and `retryDelayMs`. Pure, uses the injected `random`. |
| `task/graph.ts` | Many parents, cycle search by depth-first search |
| `run/chain.ts` | Fan-in input and merged chain |
| `scheduler/runtime.ts` | `TaskRuntime` state and `statusOf()`. Moved out of `task/registry.ts`, along with the registry (see *Changes while building*). |
| `scheduler/slots.ts` | `maxConcurrent`: a first-in, first-out concurrency limit |
| `scheduler/dispatcher.ts` | Applies pause, overlap and slots to a trigger, then starts the attempt |
| `scheduler/settle.ts` | After an attempt: bookkeeping, history, retry or finish, children and joins, the queued trigger |
| `scheduler/controls.ts` | `trigger`, `pause`/`resume`, `remove`, `cancel` |

## Checklist

1. [x] **Docs skeleton.** `docs/README.md`, this plan, `.gitignore` allowlist entries for `docs/` and `examples/`.
2. [x] **Schedules.**
   - `daysOfMonth` and `months` in the object form, canonical form, `nextCron` and `matches`. Never-matching combinations fail at parse time.
   - `{ cron }` strings with macros. The cron-string parser rejects ambiguous day fields.
   - `nextRuns` and `describe`, exported.
   - Tests: tables, the property sweep over the new fields, DST cases for month-day schedules, and type assertions.
3. [x] **Task model.**
   - Fan-in `after` (types, normalize, graph with depth-first cycle search, chain and input).
   - `retry` and `overlap` options.
   - `RunRecord.attempt` and `parentRunIds`, `RunTrigger 'manual'`, the new error codes.
4. [x] **Engine.**
   - Runtime state and `statusOf`.
   - Planner ticks cron, window and one-off schedules on time, and arms retry timers.
   - Dispatcher with overlap modes and slots; settle with retries, joins and the queue.
   - `maxConcurrent`.
   - Tests for each behaviour, plus regressions.
5. [x] **Controls.** `trigger`, `pause`/`resume` (plus by group), `remove`, `cancel`, and their events. Tests, including
   use during `stop()`.
6. [x] **Docs and examples.**
   - Package README sections and the CHANGELOG.
   - `docs/core/` pages: schedules, retries and overlap, runtime control.
   - `examples/core-*` runnable samples, type-checked in `npm run typecheck` and run in CI.

## Not in this phase

- Catch-up of missed runs, persistence of paused state, and the `missed` policy (Phase 3).
- Per-task concurrency above 1 for `allow`: the global `maxConcurrent` covers the need for now.
- A `retryOn` predicate, `'L'` (last day of month) and `nth weekday` cron syntax. These can come later if needed.
- Time zones per schedule (Phase 7).

## Changes while building

**2026-11-27:**
- **`describe` became `describeSchedule`.** A bare `describe` export would clash with the test runners' `describe` in
  users' test files.
- **The registry moved to `scheduler/registry.ts`** instead of staying in `task/`. It now holds `TaskRuntime`, which
  lives in the `scheduler` area; keeping it in `task/` would have meant an upward import or a generic registry.
- **`run:skipped` carries `parentRunIds?` (a list)**, not `parentRunId?`, to match `RunRecord.parentRunIds` and fan-in.
- **Several retries can be pending at once** (`TaskRuntime.retries` is a set): with `overlap: 'allow'`, two sequences
  of the same task can each be waiting to retry.
- **`trigger()` resolves with the failed record, not `null`, when a pending retry is dropped** by `pause()`, `remove()`
  or `stop()`. The sequence did run; it just stopped early.
- **Examples are type-checked by `npm run typecheck`** (`tsconfig.scripts.json` includes `examples/`), so the packages must
  be built first, which `npm run check` and CI already do. They run in CI via `npm run examples` (`scripts/run-examples.ts`).
