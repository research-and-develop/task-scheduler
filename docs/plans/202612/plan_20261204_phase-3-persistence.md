---
type: plan
title: Phase 3, persistence
status: done
created: 2026-12-04
updated: 2026-12-21
scope: packages/core, packages/store-sqlite
related: [../202611/plan_20261127_core-api-upgrade.md, ../../core/runtime-control.md, ../../release/releasing.md]
---

# Phase 3: persistence

## Why

Everything the scheduler knows lives in memory. A restart, a deploy or a crash forgets:
- run history;
- `times` counts, so a `times: 3` task runs three more times after every restart;
- pauses, including the ones `pauseAfterFailures` made, so a task that was stopped for failing starts failing again;
- failure streaks, `lastRun`, `lastSuccess` and `lastFailure`;
- where each schedule was. An `every: '1d'` task restarted more often than daily **never runs**, because each start
  waits a full day again;
- runs that came due while the process was down, and runs a crash or a stop cut short. They are silently lost.

A service that runs in a container is restarted on every deploy, so it hits all of these.

Phase 3 keeps that state in a store, picks it up again at `start()`, and lets a task make up a run it missed. Core
stays zero-dependency: it gets a file store built on `node:fs`. SQLite comes as a separate, opt-in package,
`@research-and-develop/task-scheduler-store-sqlite`, built on `node:sqlite`.

**Persistence stays off unless you pass a persistent store.** `createScheduler()` without `store` behaves exactly as
in 0.1.

**Versions:** core `0.2.0` (new task options, new `RunTrigger` and `SkipReason` values, a grown `Store` interface);
store-sqlite `0.1.0`, published by hand first.

**Node 24 or newer** for both packages (confirmed 2026-12-07). Core's floor moves from 22.12 to 24 in its own commit
before step 1. On every Node 24, `node:sqlite` works without a flag and prints no warning.

**Review:**
- Four independent reviews attacked the first draft: runtime semantics, storage and locking (with experiments on
  Windows and Node 24.18), API and repo mechanics, and operators running it in Docker.
- A fifth review attacked the rewrite for contradictions and re-ran the SQLite experiments for the lease design: WAL
  readers aren't blocked by a writer, a second writer gets `errcode` 5, close and reopen work in one process.
- All findings are folded in below. The biggest changes from the draft:
  - leases with a heartbeat replace pid-based locks (pid checks crash-looped containers and let two writers in);
  - SQLite no longer uses exclusive locking (the lock couldn't be released without closing, and it blocked every
    reader and backup);
  - unfinished occurrences are tracked, so a crash or a stop mid-run is made up or reported instead of lost;
  - `coveredUntil` rules were fixed (as drafted they broke the interval countdown again);
  - `catchUpWithin` was added;
  - `FileStore` uses synchronous I/O.

## Decisions to confirm

The maintainer confirms these before coding starts. Each has a recommendation and the reason.

1. **The file store lives in core** (`FileStore`). It needs only `node:fs`, and "survive a restart" shouldn't need an
   extra install. SQLite stays a separate, opt-in package:
   - core stays small;
   - `node:sqlite` isn't marked stable yet, so its API may still change, and a separate package can follow it with
     its own releases.
2. **`update()` changes are still not persisted. The code's definition wins at every start.** An action can't be
   stored, `args` may not be JSON-safe, and an override stored before a deploy would silently beat the new code.
   Persisted overrides belong with the web dashboard (Phase 5). Pauses are state, not definition, so they *are* kept.
   `update()` logs that its change lasts until restart.
3. **Pauses survive restarts, including those made by `pauseAfterFailures`.** A task that stopped itself for failing
   shouldn't start failing again because of a deploy. To make up for it, `start()` logs every restored pause as a
   `warn` with the reason and the way out, and the docs show how to resume tasks at start (for example from an
   environment variable) and how to reset one task's stored state.
4. **New task options `catchUp: 'skip' | 'once'` (default `'skip'`) and `catchUpWithin`.**
   - `'skip'` keeps today's behaviour: missed runs are not made up, but they are reported.
   - `'once'` runs one catch-up run for everything missed.
   - `catchUpWithin: '6h'` limits `'once'` to runs missed less than 6 hours ago. A daily job whose window ended 14
     hours ago usually isn't worth running at 3 a.m.
   - Running *every* missed occurrence (`'all'`) is left out: after a long outage it means a burst of identical runs,
     and nobody has asked for it.
5. **One scheduler per store, enforced by a lease with a heartbeat.**
   - The scheduler renews its lease every 10 seconds. A lease not renewed for 30 seconds is free to take.
   - A graceful `stop()` gives the lease back when it ends, so the next start claims it at once. While a scheduler
     drains its running tasks it keeps renewing, so a new instance in a rolling deploy waits for the drain.
   - `start()` waits for a held lease up to the new scheduler option `claimTimeout` (default `'2m'`): long enough for a
     crashed holder's lease to expire (30 s) or a stopping one to drain (`gracePeriod`, default 30 s). It logs that it
     is waiting, then rejects with STORE_LOCKED.
   - A scheduler that loses its lease (taken by someone else, or not renewed for 20 seconds) **fences itself at
     once**: it cancels its running tasks without a grace period, saves nothing more and stops, with a
     `scheduler:error`. It doesn't wait for a grace period while the new owner already runs the same tasks.
   - This works the same across containers, hosts and pid reuse, which pid checks can't.
6. **A restart forgets work that hadn't started:** a retry waiting for its timer, runs waiting in a queue or for a
   slot, and half-collected fan-in. These hold live results or promises and can't be stored. **An occurrence that
   started but didn't finish is remembered** (I), so `catchUp` makes it up or reports it. **It is made up at most
   once:** if the catch-up run is cut short too (perhaps it is what crashes the process), the next start reports it
   instead of running it again, so a crashing run can't put the service in a restart loop (F).
7. **A store the scheduler can't read stops `start()`** (`STORE_INVALID`), with the path and the way to recover:
   starting with no state would silently resume paused tasks. One malformed task entry resets only that task, with a
   `scheduler:error`. An entry written by a newer version is left untouched (never overwritten).
8. **CI tests Node 24 and the newest release line (`latest`)**, on Linux and Windows, for both packages.
9. **`SqliteStore` is the recommended store for production; `FileStore` for a single small service.** Both are safe for
   one scheduler. Only SQLite fences every save against a lost lease inside the same transaction; `FileStore`'s check
   leaves a moment between check and write (H4).

## Words used below

- **State store:** a store that also keeps task state (the optional methods in B). `FileStore`, `SqliteStore` and the
  test store `createMemoryStateStore()` are state stores. `MemoryStore`, the default, is not: it keeps history only,
  as today. So is a custom store with only `recordRun` and `listRuns`.
- **Stored task:** one task's saved state, `{ name, state }`. `state` is a JSON value the scheduler writes and reads.
  Stores keep it as is and never look inside.
- **Lease:** the claim one scheduler holds on a store, with an owner id and the time it was last renewed.
- **Restore:** applying stored tasks to the registered tasks at `start()`.
- **Covered until:** the instant up to which every occurrence of the task's schedule was dealt with: it ran, it was
  skipped by `overlap`, or it was deliberately not made up. Missed occurrences are the ones after it.
- **Open occurrence:** a scheduled or catch-up occurrence whose run sequence has been asked for but hasn't been dealt
  with (I). It is identified by its **occurrence time**, the instant it was due, which a retry keeps even though the
  retry's own `scheduledFor` is later.

## A. What is kept

| `TaskState` field | Kept | After a restart |
|---|---|---|
| `paused` (reason and time) | yes | Still paused, same reason; logged as a `warn` at start. |
| `runCount` | yes | Counting continues. |
| `consecutiveFailures` | yes | The streak continues, so `pauseAfterFailures` counts across restarts. |
| `lastRun`, `lastSuccess`, `lastFailure` | yes | Shown in snapshots as before. |
| `occurrences` | yes, unless the trigger changed | `times` keeps counting. |
| `lastScheduledFor` | yes, unless the trigger changed | Windows still run once per window. |
| `coveredUntil` (new) | yes, unless the trigger changed | Missed runs are found from it (F). |
| `openSince` (new) | yes, unless the trigger changed | The earliest open occurrence; made up or reported (I). |
| `catchUpTried` (new) | yes, unless the trigger changed | The occurrence the last catch-up run made up; never made up twice (F). |

**Not kept**, recomputed or lost (decision 6): `disabled` (planning finds it again), `done`, timers and `nextRunAt`,
the runaway guard's start times, retries waiting, queues, runs waiting for a slot, and fan-in joins.

**The trigger key.** Each stored task carries a key for the task's trigger without its bounds: today's
`compareTriggers` in `update.ts:28`, moved to `task/trigger-key.ts` and shared. A key that no longer matches means the
code changed the trigger between runs. Then, as an `update()` of the trigger does, `occurrences`, `lastScheduledFor`,
`coveredUntil` and `openSince` start over; the rest is kept. A change to `from`, `until` or `times` keeps the counts and
sets `coveredUntil` to now (F). An `every` from an environment variable that changed (`'5m'` → `'1m'`) is a trigger
change: the countdown restarts from now. The docs show this as a table, including the window case: a window moved
from `15:00-19:30` to `09:00-10:00` at noon may run in both windows that day.

**Stored format.** `state` is `{ v: 1, trigger: <key>, ...TaskState }`. Version 1 grows only by adding optional
fields, and readers ignore fields they don't know. An entry with `v` above 1 was written by a newer version: the task
runs with fresh state this process, its entry is never overwritten, and a `scheduler:error` says so once.

## B. The `Store` interface

Four optional methods. A store has all four or none; `createScheduler()` throws a `TypeError` for a partial set, as
`resolveOptions` already does for bad option combinations (`options.ts:42`).

```ts
export interface StoredTask {
    readonly name: string;
    /** JSON-safe; written and read by the scheduler. Stores keep it as is. */
    readonly state: unknown;
}

export interface LeaseRequest {
    /** Random per scheduler instance. */
    readonly owner: string;
    /** The scheduler's clock, epoch ms. Stores never read the time themselves. */
    readonly now: number;
    /** A lease not renewed for this long is free to take. */
    readonly expiresAfterMs: number;
}

export interface StoreClaim {
    readonly tasks: readonly StoredTask[];
    /** Where the data lives, for logs: a directory, a file. */
    readonly location?: string;
    /** When the previous scheduler last saved, epoch ms, if known. */
    readonly lastSavedAt?: number;
}

export interface Store {
    recordRun(run: RunRecord): void | Promise<void>;
    listRuns(query: StoreQuery): StorePage | Promise<StorePage>;
    /**
     * Takes the lease and returns the saved tasks. Throws a `TaskSchedulerError`: STORE_LOCKED (with the holder and
     * when its lease expires) if another owner holds a live lease, STORE_INVALID if the data can't be read.
     */
    claim?(request: LeaseRequest): StoreClaim | Promise<StoreClaim>;
    /** Renews the lease. Throws STORE_LOCKED if another owner holds it. */
    renew?(request: LeaseRequest): void | Promise<void>;
    /**
     * Saves and deletes tasks in one atomic step, only while `request.owner` holds the lease (STORE_LOCKED otherwise).
     * `request.now` is the save time the store records. After a crash, either all of it is there or none of it.
     */
    saveTasks?(request: LeaseRequest, put: readonly StoredTask[], remove: readonly string[]): void | Promise<void>;
    /** Gives the lease back. Does nothing if `owner` doesn't hold it. The store can be claimed again afterwards. */
    release?(owner: string): void | Promise<void>;
}
```

**Lease rules**, the same for every store, decided on `request.now`:
- A lease is **live** if `now - renewedAt < expiresAfterMs`. A `renewedAt` later than `now + expiresAfterMs` (a clock
  set back since it was written) counts as expired, so it can't lock everyone out until the clock catches up.
- `claim` takes a missing, own or expired lease, and refuses a live one held by someone else.
- `renew` and `saveTasks` by the holder succeed even after expiry, as long as nobody else took it. They fail once
  another owner holds it.

**Contract rules** (in the docs and in `storeContract`):
- `listRuns` and `recordRun` work whether or not the store is claimed: `history()` after `stop()` keeps working, and
  stores without the state methods are unchanged.
- **`recordRun` gives each run its sequence number when it is called, in call order**, even if the write finishes
  later. Paging depends on it.
- A cursor from another store, or one the store can't read, gets `INVALID_ARGUMENT`, never an empty page.
- `saveTasks` with a name in both `put` and `remove` keeps the `put` (a `remove()` then `add()` of the same name in one
  tick).
- `claim` after `release` works, on the same instance and on a new one.
- **The scheduler never closes a store.** `SqliteStore` has a `close()` the user calls after `stop()`.

**`MemoryStore` doesn't change.** It is the default and keeps history only, so a default scheduler claims nothing,
arms no lease timer and saves nothing: existing code and tests (which count pending timers) see no difference.
`/testing` exports **`createMemoryStateStore(options?)`**, an in-memory state store for tests: sharing one between two
schedulers in turn is how tests (and users testing their own recovery) restart in one process.

A scheduler has **persistence on** when its store has the four methods. Everything in C to J applies only then.

**`storeContract`** moves from `test/contracts/store-contract.ts` to `src/store/contract/` (`runs.ts` for history and
paging, `state.ts` for B), each under the 250-line limit, and is exported from `/testing`. It asserts on error `.code`,
never `instanceof`, so a store tested against another copy of core still passes.

## C. Lifecycle

**`start()`**:
1. Check the task graph, as today. Throws; nothing is claimed.
2. With persistence on, claim the store. While another owner's lease is live, log `info` once (`waiting for the store
   at <location>: held by <host> pid <pid>, renewed <n>s ago`) and try again every 10 seconds, or at the lease's
   expiry if that's sooner, on the injected clock. After `claimTimeout` (default `'2m'`), `start()` rejects with
   STORE_LOCKED, naming the holder.
3. Restore (E) every registered task.
4. Become `running`, start the lease timer, emit `scheduler:started`, log one `info` summary (G).
5. Activate each task: the catch-up decision (F), the startup run, then planning.

**Concurrency, each with a test:**
- The public state stays `idle` until step 4. A second `start()` while one is in progress returns the same promise
  (today it would throw "already running" only after step 4).
- `stop()` during steps 2–3: it moves the lifecycle to `stopping` as today, cancels the claim wait at once (it doesn't
  wait out `claimTimeout`; a `pm2` kill timeout is 1.6 s), releases the lease if the claim had already succeeded, and
  saves nothing. `start()` then rejects with INVALID_STATE (`stop() was called while start() was claiming the store`).
- `start()` rejecting (STORE_LOCKED, STORE_INVALID) leaves the scheduler `idle` and unclaimed. `stop()` afterwards
  saves and releases nothing; `start()` may be called again.
- `add()` and `update()` during steps 2–3 apply to the runtime that step 3 restores, so restore sees the new trigger.
- `add()` after start, of a task with a stored entry: the entry is restored (E) and the catch-up decision (F) runs as
  part of its activation, as at start.

**While running:** a lease timer renews every 10 s (`expiresAfterMs` is 30 s).
- A renewal that fails with an I/O error is retried at the next tick.
- If `renew` throws STORE_LOCKED, or no renewal has succeeded for 20 s (expiry minus one renewal interval, so it fences
  itself before anyone can take over), the scheduler **fences itself**:
  - it reports `scheduler:error` (STORE_LOCKED: `lost the store at <location>; stopping`);
  - it cancels running tasks at once, with no grace period;
  - it saves nothing more (no final save, no retry of a refused save);
  - it stops.
- The renewal timer is `unref`'d, so it never keeps Node alive by itself; the schedule timers do that, as today.

**`stop()`**, after the grace period and the last runs have settled (today's steps). The lease keeps being renewed
during the grace period: the stopping scheduler still runs tasks, so nobody else may.
1. Wait for pending `recordRun` writes.
2. The final save (D), with a short bounded retry (3 tries), except after STORE_LOCKED.
3. Stop the lease timer and `release`.
4. Emit `scheduler:stopped`.

Steps 1–3 run only if the store was claimed by this scheduler and it didn't fence itself. A failing save or release is
a `scheduler:error`; `stop()` still resolves. Saves also happen continuously during the grace period, so a `SIGKILL`
in the middle loses at most the last batch.

**`simulateCrash(scheduler)`** in `/testing` cancels every timer of a scheduler (schedule, retry, lease, save retry)
and aborts its runs, without saving or releasing: what a killed process leaves behind. Tests (ours and users') then
advance the fake clock past the lease expiry and start a second scheduler on the same store.

**`remove()`** deletes the task's stored entry in the next save and from the in-memory map of stored entries, so
`remove()` then `add()` of the same name starts fresh.

**Timers.** The lease timer, the save-retry timer and the claim wait use `clock.setTimer`, as `stop()`'s grace timer
does. They aren't run timers, so rule 5 (only the planner arms schedule and retry timers) holds. `Clock.setTimer`
gains an optional `{ unref }` for the lease timer; `systemClock` passes it to `long-timer.ts`, the fake clock ignores it.

## D. Saving

**What triggers a save:** a `touch()` wherever `TaskState` changes:
- a timer firing (planner);
- an attempt starting or finishing;
- a sequence ending;
- pause and resume;
- `update()` of the trigger or bounds, and re-enabling;
- `remove()`;
- restore and the catch-up decision at start.

**How:**
- `touch()` schedules one flush with `queueMicrotask` if none is scheduled.
- A flush builds the stored form of every task and saves only the entries whose JSON differs from what was last saved,
  plus removed names, in one `saveTasks` call. Each task's JSON is cached by a change counter, so unchanged tasks
  aren't re-serialized.
- One save is in flight at a time. Touches during it schedule one more flush after it.
- Diffing means a missed `touch()` is caught by the next flush or by the final save. The consistency property test
  (K) checks that the stored state equals the runtime state after any sequence of operations.
- **A failed save** is a `scheduler:error`. Nothing is marked saved. A retry timer tries again after 1 s, doubling to
  30 s, so a quiet scheduler still gets its state saved. Repeated failures with the same error are reported once
  until a save succeeds, so a read-only volume doesn't flood the logger (or a Telegram channel).

**Guarantees, stated in the docs:**
- **No exactly-once.** State is saved moments after a change, not before an action starts. An occurrence that started
  is remembered as open (I) until its sequence completes, so a crash mid-run is made up (`'once'`) or reported
  (`'skip'`). It may then run twice if the crash came after the action's effect but before the completion was saved.
  Actions that matter should be idempotent.
- The run record and the state are separate writes. After a crash between them, history can lack a run that `runCount`
  counts. Harmless, and documented.

## E. Restoring

For each registered task with a stored entry:
1. Parse the entry (`parseStoredTask`, rule 3). Malformed: `scheduler:error` (STORE_INVALID, naming the task), fresh
   state, and the entry is overwritten at the next save. `v` above 1: fresh state, and the entry is never overwritten
   in this process (A).
2. Compare trigger keys (A).
3. **Clock check.** A `lastScheduledFor`, `coveredUntil`, `openSince` or `paused.at` later than now means the clock went
   backwards, or the data came from a machine with a wrong clock. Clamp them to now and log a `warn`. Without this the
   planner's cursor (`max(now, lastScheduledFor)`) would hold the task back until the old time. The interval countdown
   (H) clamps `lastRun.finishedAt` the same way when it reads it, without rewriting the record.
4. Copy the fields into the runtime's `TaskState`.

A registered task without a stored entry starts fresh, with `coveredUntil = now` at activation: a task's first start
with a state store never makes anything up.

Stored entries with names that aren't registered stay in memory (a task added later in this process gets its state)
and in the store. They're listed in the start summary (G). Nothing deletes them automatically.

## F. Missed runs and `catchUp`

**`coveredUntil` is set:**
- to now on first activation without stored state, on `resume()` (which also clears `openSince`), on re-enabling a
  disabled task, on an `update()` or restore that changes the trigger or the bounds;
- to `max(at, now)` when a schedule timer fires for occurrence `at`, whatever happens to the run. Occurrences a late
  timer jumped over (a laptop asleep, a blocked event loop) are deliberately not made up, as today;
- by the catch-up decision at start, as in the table below.

It doesn't move while the task is paused or disabled: time spent paused is never "missed".

**Finding missed runs** is a pure function in `schedule/missed.ts`:

```ts
/** The first missed occurrence: after `cursor.after`, at or before `now`. Null if none. One `nextRunAt` call: bounded. */
export function firstMissed(schedule: Schedule, cursor: ScheduleCursor, now: number, env: ScheduleEnv): number | null;
```

- **Cron and one-off (`at`):** cursor `{ after: coveredUntil, last: lastScheduledFor, count: occurrences }`. A one-off
  time that passed while the process was down is caught. One that had passed before the task was first seen isn't,
  because `coveredUntil` is later than it.
- **Windows:** missed only if a whole window passed. `firstMissed` asks `nextRunAt` with `random: () => 1 - 2 ** -53`
  (`randomInt` needs a value below 1), which returns the window's **latest second**. If even that is at or before now,
  the window is gone. That latest second is what's reported as the missed time and becomes the catch-up run's
  `scheduledFor` and `lastScheduledFor`, inside the window, so once-per-window holds. A window still open at start isn't
  missed: the planner picks a time in what's left of it, as today.
- **Intervals:** the cursor is the countdown base (H). Missed means the countdown ran out while stopped; the missed
  time is when it ran out.
- `from`, `until` and `times` apply: an occurrence outside them isn't missed. One missed before `until` is still made up
  after `until` has passed; then the task is `done`.
- `firstMissed` can throw `NO_NEXT_RUN` (as `nextRunAt` can). The decision catches it and disables the task through
  `planner.disable`, as planning does, so one bad task can't leave the start half done.
- Only the first missed occurrence is found. With `'skip'` the report names it ("since …"), not a count.

**The decision at activation**, for a schedule task with stored state that isn't paused or disabled:

| Situation | `'skip'` (default) | `'once'` |
|---|---|---|
| Nothing missed, no open occurrence | Plan as usual. | Plan as usual. |
| Missed, or an open occurrence (I) | Report it (G): `run:skipped` with reason `missed` and trigger `schedule`. Set `coveredUntil = now`, clear `openSince`. Plan from now. | One run, trigger `catch-up`, `scheduledFor` = the earliest of `openSince` and the first missed time. Planning waits until it starts (below). |
| …but nothing within `catchUpWithin` | (same as left) | Treated as `'skip'`. |
| …and the task has `runOnStart` | Not reported: the startup run is about to happen anyway. | The catch-up run replaces the startup run. A start runs a task at most once. |

**`catchUpWithin`** moves the search start, so it never hides a recent miss behind an old one: missed occurrences are
searched from `max(coveredUntil, now - catchUpWithin)`, inclusive (an occurrence exactly `catchUpWithin` ago counts).
A `*/5` cron task down for 7 hours with `catchUpWithin: '6h'` still makes up one run. An open occurrence counts if
`openSince` is within it; an interval if its countdown ran out within it.

**When the catch-up attempt starts** (not when it is asked for): `coveredUntil` moves to now, `occurrences` grows by
one, `lastScheduledFor` becomes `max(lastScheduledFor, scheduledFor)` (it never moves back, so a window that already ran
isn't run again), and then the task is planned. Planning after the count means `times` can't be exceeded: with
`times: 3` and two runs done, the catch-up is the third and planning finds no fourth. A catch-up waiting for a
`maxConcurrent` slot, or dropped by `stop()` or a crash, changes none of this and stays open (I), so it is still owed
at the next start. An interval plans when the catch-up run ends, as a startup run does.

**At most one catch-up per occurrence.** When the catch-up attempt starts, `catchUpTried` is set to its
`scheduledFor` and saved with the rest. At the next start, an open occurrence with `openSince` at or before
`catchUpTried` was already tried once: it is reported as with `'skip'` (reason `missed`, with a message that its
catch-up run was cut short too) and planning goes on from now. Missed occurrences after it are new and are made up as
usual. Without this, a run that crashes the process would be retried at every restart, forever.

**Counting:** with `'skip'`, missed occurrences don't count toward `times`; one catch-up run counts as one. The docs say
so: a `times: 3` hourly task after a ten-hour outage still has three runs left.

**With persistence off** (the default `MemoryStore`, or a history-only custom store), `catchUp: 'once'` can't find
anything. `start()` logs one `warn` naming the tasks that set it.

**Options:** `catchUp` and `catchUpWithin` are valid only on schedule tasks (`INVALID_TASK` with `after`).
`catchUpWithin` needs `catchUp: 'once'`. Both appear in the snapshot. They aren't in `TaskPatch`: the decision happens
only at start, so changing them at runtime could never take effect (decision 2).

## G. What `start()` reports

One `info` line: `started with N task(s); restored M from <location> (last saved <ISO>, <n> ago)`, or `first start
with <location>, nothing restored`. Then:
- a `warn` per restored pause: `task "x" has been paused since <time> (<reason>); call scheduler.resume("x"), or reset
  its state (see docs)`;
- one line for missed runs, listing each task, the first missed time and what happened (`made up`, `skipped`, `older
  than catchUpWithin`). `warn` if any cron, window or one-off task is listed; `info` if only intervals are;
- an `info` listing stored entries whose tasks aren't registered;
- the `warn` for `catchUp: 'once'` without a state store.

`run:skipped` with reason `missed` is emitted once per task that had something missed and not made up. It isn't
logged on its own (the summary line above covers it), unlike other skips.

## H. Intervals keep their countdown

`every` counts from the end of the previous run. Today a restart throws that away. After a restore, the countdown base
is `max(lastRun.finishedAt, coveredUntil)` (the finish time parsed from ISO and clamped to now). Its next occurrence is
`firstMissed`'s answer (or `nextRunAt` with that cursor):
- **in the future:** the timer is set for it, and the countdown continues where it was. `coveredUntil` is not touched;
- **at or before now:** the countdown ran out while stopped. That's a missed run, decided as in F;
- **no stored state:** as today, from now.

`lastRun` is whatever attempt finished last, a manual one included, which matches today (any finished run re-plans an
interval). `coveredUntil` covers a task that was resumed or first activated after its last run.

**Planner change:** `planner.arm(runtime, { after })` takes an optional cursor for this first plan. Today `arm` always
searches from `max(now, lastScheduledFor)` (`planner.ts:52`), so a countdown base in the past can't produce a future
time. Every later plan counts from the end of a run, as today. The catch-up run on an interval defers planning until it
ends, like the startup run today (`create-scheduler.ts:59`).

## I. Open occurrences

**The key.** `PendingRun` gains `occurrence?: number`, the instant the occurrence was due. The planner sets it on
schedule runs and the catch-up decision on catch-up runs; startup, manual and dependency runs have none and aren't
tracked. A retry copies the run (`{ ...run, attempt, scheduledFor, previous }` in `scheduleRetry`), so it keeps
`occurrence` while its own `scheduledFor` moves. The runtime keeps a count per occurrence time (several with `overlap:
'allow'` or `'queue'`). `openSince` is the earliest, saved with the state.

| Event | Where it's seen | Effect |
|---|---|---|
| A schedule timer fires, or a catch-up run is asked for | planner; catch-up decision | Added. |
| Skipped before starting (`overlap`, `queue-full`, `paused`, `updated`) | `dispatcher.#skip` | Removed: it was dealt with. |
| Its sequence completes while the scheduler is running | `endSequence(…, 'completed')` | Removed. |
| Its sequence completes **while stopping** with an outcome other than `success` (cancelled at the end of the grace period, or failed and not retried because the scheduler is stopping) | `endSequence(…, 'completed')` with `!ctx.isRunning()` | **Kept**: the next start makes it up or reports it. |
| Its sequence completes while stopping with `success` | same | Removed. |
| Abandoned while running (`pause()`, `remove()`, `update()` of the trigger, the runaway guard) | `endSequence(…, 'abandoned')` with `ctx.isRunning()` | Removed: deliberately given up. |
| Abandoned while stopping (a retry waiting, a run waiting for a slot or in a queue) | `endSequence(…, 'abandoned')` with `!ctx.isRunning()` | **Kept.** |
| The process dies | | Kept as last saved. |

`ctx.isRunning()` is what tells `stop()` apart from the others: `stop()` switches to `stopping` before it drops
anything (`create-scheduler.ts:73`). A `pause()` or `remove()` called during stopping is treated like the stop.
`resume()` clears `openSince`, as a pause abandoned its sequences anyway.

A child whose run a crash cut short isn't made up on its own; its parent's catch-up run triggers it again. The docs
list this.

**Code points.** `dispatcher.ts` is at 246 of 250 lines and these hooks need it, so step 1 splits it first: skips,
`#endUnstarted` and the runaway guard move to a new `scheduler/dispatch-ends.ts`. `open-occurrences.ts` exposes
`onAsked`, `onSkipped`, `onEnded(runtime, run, how, outcome)` and `onAttemptStart` (for the catch-up rules in F),
called through `SettleDeps` and the dispatcher's start path.

## J. Stores

### J1. `FileStore` (core)

```ts
const store = new FileStore({ dir: './data/scheduler', historyLimit: 100 });
const scheduler = createScheduler({ store });
```

**Synchronous I/O.** Every method uses synchronous `node:fs` calls on small files. That keeps writes in order without a
queue, makes crash points easy to reason about, and lets fake-clock tests settle without waiting for the thread pool.
The cost is a few milliseconds of blocked event loop per save; the docs say so.

**Files** in `dir` (created if missing; the path is resolved with `realpath` so `./a` and `a` are the same store):

| File | Holds | Written by |
|---|---|---|
| `state.json` | `{ format: 'task-scheduler/file-store', version: 1, savedAt, owner, epoch, nextSeq, tasks: { [name]: state } }` (`savedAt` is the save's `request.now`), indented 2 spaces so a person can read and edit it while stopped | Write `state.<owner>.tmp`, `fsync`, rename over `state.json`, then `fsync` the directory (skipped on Windows, where it fails with `EPERM`). Stale `*.tmp` files are deleted at claim. |
| `runs.jsonl` | One `{ "seq": n, "run": RunRecord }` per line, in the order recorded | Appended. |
| `lease.json` | `{ owner, host, pid, renewedAt, epoch }` | Through a temp file and a rename; see J2. |

On POSIX the directory gets mode `0o700` and files `0o600`. Windows ignores modes; the docs say so. The store refuses a
`state.json` or `lease.json` that is a symlink.

**History:**
- At claim, a torn last line (a crash mid-append) is cut off at the last newline, so the next append can't glue onto it.
- `seq` continues from `max(nextSeq in state.json, last line + 1)`, so a compaction or a torn file can't reuse sequence
  numbers that cursors still hold.
- The store keeps an index of the last `historyLimit` runs per task. When the file holds more than twice what the index
  keeps plus 1000 lines, it is rewritten through a temp file and a rename. Compaction also runs at claim if the file is
  already over, so a crash loop can't let it grow. A compaction that fails is reported once and retried at the next
  append.
- Cursors are `f:<seq>`. A cursor from before a compaction still means "older than that".
- Appends aren't `fsync`ed: losing the last few records in a power cut is acceptable. State is synced.
- **Size:** about 0.5 KB per run. Five tasks every 5 minutes with `historyLimit: 100` keep `runs.jsonl` under 1.5 MB.

**Errors:** an unreadable `state.json` or `lease.json`, or a `version` above 1 → STORE_INVALID with the path and the fix
(restore a backup, or move the file aside to start fresh). A file-system error (permissions, disk full) → `INTERNAL`
with the cause and the path. A directory that can't be written fails `claim()`, not the first save, so a read-only
volume stops `start()` at once.

### J2. `FileStore` leases

`claim` reads `lease.json`:
- **missing, ours, or not renewed within `expiresAfterMs` (by the scheduler's `now`):** write a new lease with
  `epoch + 1` to a temp file and rename it over `lease.json`. A previous holder that didn't release is logged as a
  `warn` (`took over the store from <host> pid <pid>, last renewed <n>s ago`);
- **live and someone else's:** throw STORE_LOCKED with the holder and when it expires. `start()` waits (C).

`renew` and `saveTasks` re-read `lease.json` and throw STORE_LOCKED if the owner isn't ours, then write.
- Two starters racing for one expired lease can both rename. The loser finds out at its first renewal (10 s) or save,
  and fences itself (C).
- `state.json` records the `owner` and `epoch` it was written under. A save refuses to replace a `state.json` written by
  another owner with an epoch at or above its own. Comparing the owner too tells two racers with the same epoch apart.
- Between the owner check and the rename there is still a moment where a takeover can slip in. That's why decision 9
  recommends SQLite for production.

On Windows a rename over a file another program holds open fails with `EPERM` or `EBUSY`. For `state.json` the save
fails and the retry timer tries again (D). For `lease.json` the renewal fails and the next tick tries again, counting
toward the 20-second fencing limit.

Clock skew between hosts shortens or lengthens the effective expiry; the docs say so.

### J3. `SqliteStore` (new package)

`@research-and-develop/task-scheduler-store-sqlite`, in `packages/store-sqlite`:

```ts
import { SqliteStore } from '@research-and-develop/task-scheduler-store-sqlite';
const store = new SqliteStore({ path: './data/scheduler.db', historyLimit: 1000 });
const scheduler = createScheduler({ store });
// on shutdown: await scheduler.stop(); store.close();
```

- **Package:** ESM, zero dependencies, `node:sqlite` only. `peerDependencies: { "@research-and-develop/task-scheduler":
  "^0.2.0" }`, which for 0.x means 0.2.x only: a core 0.3.0 needs a store-sqlite release too, because the `Store`
  interface may change with it. `engines: { node: ">=24" }`.
- **Schema** (version in `PRAGMA user_version`):
  - `runs(seq INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, outcome TEXT, trigger TEXT, started_ms INTEGER, record TEXT NOT NULL)`,
    indexed on `(task, seq)` and `(started_ms)`;
  - `tasks(name TEXT PRIMARY KEY, state TEXT NOT NULL)`;
  - `lease(id INTEGER PRIMARY KEY CHECK (id = 1), owner TEXT, host TEXT, pid INTEGER, renewed_ms INTEGER, saved_ms INTEGER)`.
- **Pragmas:**
  - `journal_mode=WAL`: readers never block the writer, and the writer doesn't block readers (verified);
  - `synchronous=FULL`: a committed save survives a power cut, matching `FileStore`'s `fsync`;
  - `busy_timeout=250`: the wait is synchronous and blocks the event loop, so it stays short; a busy store fails the
    call, which is retried like any failed save;
  - `journal_size_limit` 64 MB.
- **No exclusive locking.** Other processes can read the database while the scheduler runs (`sqlite3` CLI, backups). A
  reader that stays open for a long time holds back WAL checkpoints, so the `-wal` file grows until it closes; the docs
  say so.
- **Leases:** `claim`, `renew` and `saveTasks` each run in `BEGIN IMMEDIATE … COMMIT` and check the lease row in the
  same transaction, so a save after losing the lease is refused with no gap. The lease rules are those of B.
  `recordRun` doesn't check the lease (it has no owner). A fenced scheduler stops at once, so at most its last records
  land.
- **Schema setup and migrations** run inside `BEGIN IMMEDIATE`, so two processes opening a new file together can't
  both create it.
- **Writes:** `recordRun` inserts and trims rows beyond `historyLimit` in one transaction. `node:sqlite` has no
  `transaction()` helper, so the store uses explicit `BEGIN`/`COMMIT`/`ROLLBACK`.
- **The connection is opened on first use, and `close()` closes it.** `DatabaseSync.close()` throws if called twice and
  every use after it throws (verified), so the store keeps its own handle state: `close()` is idempotent and the next
  use reopens.
- **Cursors** are `s:<seq>`, the row id.
- **Errors:** `node:sqlite` throws `code: 'ERR_SQLITE_ERROR'` with a numeric `errcode` (verified: 5, `database is
  locked`, for a second writer, in-process and across processes).
  - Busy or locked (`errcode & 0xff` of 5 or 6) → `INTERNAL` with the cause. The lease, not SQLite's lock, decides
    ownership.
  - `26` (not a database), or a `user_version` above the store's → STORE_INVALID.
  - Mapping falls back to the message. Checked in CI on Node 24 and `latest`.
- `historyLimit` defaults to **1000**: SQLite keeps it cheaply and queries it by index.
- **Docs:**
  - Back up with `sqlite3 scheduler.db ".backup copy.db"` or `VACUUM INTO`, never by copying the `.db` alone, which
    misses the `-wal` file.
  - SQLite locking is unreliable on network file systems and on Docker Desktop bind mounts from Windows; use a named
    volume.

## K. Testing

- **Contract:** `storeContract` runs its history part against `MemoryStore`, and all of it against
  `createMemoryStateStore()`, `FileStore` (a temp dir per test) and `SqliteStore` (a temp file per test). It covers B's
  rules:
  - round trip, atomic save, `put` winning over `remove`;
  - a live lease refused, an expired one taken over, a `renewedAt` in the far future counting as expired;
  - a late renewal by the holder succeeding when nobody took over;
  - save and renew refused after a takeover;
  - claim after release on the same and a new instance, release by a non-owner doing nothing;
  - sequence numbers in call order, foreign cursors.
- **Restart helper** in `test/helpers/persistence.ts`: `restart(store, clock, tasks)` builds a second scheduler on the
  same store and fake clock. Crashes use `simulateCrash` from `/testing` (C), then advance the clock past the lease
  expiry.
- **Existing tests** that count pending timers keep passing untouched: the default store has no lease timer (B).
- **Consistency property test:** with `seededRandom`, random sequences of runs, failures, pauses, resumes, updates,
  removes, stops and crashes; after each `flush`, the decoded stored state equals each runtime's `TaskState`. Uses
  `test/helpers/sweep.ts`.
- **Catch-up and countdown tables:**
  - one test per row of F, per bullet of H and per row of I, for every schedule kind;
  - a retried run's occurrence closing when its sequence ends;
  - a run cancelled at the end of the grace period, made up at the next start;
  - `times` not exceeded by a catch-up;
  - `catchUpWithin` finding a recent miss behind an old one, and its inclusive boundary;
  - `lastScheduledFor` never moving back;
  - a catch-up for a task added after start;
  - `times`, `until` and `from`;
  - `runOnStart` together with catch-up;
  - paused and disabled tasks;
  - the clock going backwards;
  - a late timer;
  - **repeated restarts inside one interval: an `every: '1d'` task restarted every 6 hours still runs daily.**
- **Lifecycle:**
  - every concurrency case in C;
  - `stop()` cancelling a claim wait at once;
  - a rolling deploy: a second scheduler waiting while the first drains, then claiming;
  - `claimTimeout` expiring;
  - fencing on STORE_LOCKED and after 20 s without a renewal (runs cancelled at once, no final save);
  - `stop()` without a claim saving nothing;
  - pending `recordRun` writes finishing before `release`.
- **DST:** missed-run detection across spring-forward and fall-back, in `dst.dst.test.ts`.
- **FileStore:** a torn last line followed by an append; compaction at claim and with cursors; `nextSeq` after a
  truncated file; corrupt and symlinked files; a read-only directory failing `claim`; the epoch check.
- **SqliteStore:** a second instance on the same file gets STORE_LOCKED while the lease is live and takes over after it
  expires; claim, release and claim again in one process; trimming; schema version checks; error mapping.
- **Store-sqlite tests import core from source:** its Vitest project aliases `@research-and-develop/task-scheduler` and
  `/testing` to `packages/core/src`, so a local `npm test` never runs stale `dist` and there is one copy of core.
- **Smoke test:** packs both packages and installs them together. It starts a scheduler on each store in one process,
  stops it, starts a second process on the same data and checks the restored `runCount`. It also covers ESM, CJS
  (including `typeof storeContract` from `/testing`) and a strict type-check.

## L. Errors, events, exports

- **Error codes** (each with a doc comment and a test that produces it):
  - `STORE_LOCKED`: another scheduler holds the store's lease, or took it over.
  - `STORE_INVALID`: the store's data can't be read or was written by a newer version.
- **`RunTrigger`** gains `'catch-up'`; **`SkipReason`** gains `'missed'`. Both are new union members, so code with
  exhaustive switches needs a case (hence 0.2.0; the CHANGELOG says so). Every list of their values is derived from one
  `const` object (`run/types.ts`, `events/event-map.ts`): `run/query.ts:45` (the `history()` filter would otherwise
  reject `'catch-up'`) and `scheduler/run-guards.ts:10` (`'missed'` logs at `warn` in its own summary, G).
- **Task options** `catchUp` and `catchUpWithin` on `ScheduledTaskDefinition`, in `normalizeTask` and `TaskSnapshot`;
  not in `TaskPatch` (F).
- **Scheduler option** `claimTimeout` (a `DurationInput`, default `'2m'`). `Clock.setTimer` takes an optional
  `{ unref }`.
- **Exports:**
  - from the root: `FileStore`, `FileStoreOptions`, `StoredTask`, `StoreClaim`, `LeaseRequest`;
  - from `/testing`: `storeContract`, `ContractRunner`, `createMemoryStateStore`, `simulateCrash`;
  - from the new package: `SqliteStore`, `SqliteStoreOptions`.
- **`api.types.ts`** covers each of them, plus `@ts-expect-error` for `catchUp` on a task with `after` and in a patch.
- A custom store that already had a method called `claim`, `renew`, `saveTasks` or `release` for its own reasons now
  trips the all-or-none check. The CHANGELOG names this.

## M. Docs, examples, release

- **`docs/core/persistence.md`** (new): turning it on (one line), what is kept and what isn't, definition versus state
  (code wins, store wins), the lifecycle, catch-up with examples, the countdown, open occurrences, guarantees, leases,
  and choosing a store.
- **Operating** section in the same page:
  - Docker: a volume or bind mount for the data directory, `chown` for a non-root user, `.gitignore` and
    `.dockerignore` entries;
  - stopping in time: Docker's 10 s default (`stop_grace_period`), and `pm2-runtime`'s `kill_timeout` (1.6 s by
    default). `gracePeriod` must be shorter than both, or the final save is cut off; with continuous saving, that
    loses at most the last batch;
  - resetting one task (stop, delete its key from `state.json`, or its row from `tasks`), and everything (delete the
    directory or database);
  - resuming tasks at start from an environment variable;
  - what `STORE_LOCKED` and `STORE_INVALID` at start mean and how to recover. Both make `start()` reject, so a service
    that exits on it restarts in a loop until the cause is fixed;
  - restoring a backup acts like an outage of that length;
  - moving the data directory to another host works.
- **Package README:** a short *Persistence* section, and the *Known limitations* line goes. The shutdown example
  becomes `scheduler.stop().finally(() => process.exit(0))` with a store note. Every "until Phase 3" in the code and
  docs is updated: `schedule/types.ts`, `controls.ts`, `task-state.ts`, `task/types.ts`, `store/store.ts`, the README.
- **CHANGELOG** for 0.2.0: the default changes nothing for existing users; exhaustive switches; the all-or-none check.
- **`packages/store-sqlite/`**: `README.md` (its npm page), `CHANGELOG.md`, `LICENSE`.
- **Examples:** `examples/core-persistence/main.ts` (a `FileStore` in a temp dir, a fake-clock restart, a catch-up run
  with `catchUp: 'once'` and `catchUpWithin` on a window task) and `examples/store-sqlite/main.ts`.
- **Root and agent docs:** the root README packages table and roadmap; AGENTS.md *Where to look* (the new package,
  `store/`).
- **Release:** `docs/release/releasing.md` covers the first publish of store-sqlite by hand, then its own trusted
  publisher on npmjs.com. `release.yml` already derives `packages/store-sqlite` from a `store-sqlite-v0.1.0` tag. Core
  0.2.0 is released before store-sqlite, whose peer range needs it.
- **CI:** the store-sqlite Vitest project runs everywhere core's does (Node 24 and `latest`, Linux and Windows). No
  version-dependent projects.

## N. Module layout

Current sizes (limit 250): dispatcher 246, task/normalize 168, run/run-task 167, scheduler/controls 163,
scheduler/api 137, scheduler/planner 117, create-scheduler 115, scheduler/update 102.

| File | Layer | What it does |
|---|---|---|
| `scheduler/dispatch-ends.ts` | scheduler | Skips, `#endUnstarted` and the runaway guard, split out of `dispatcher.ts` (246 lines) before anything is added |
| `task/trigger-key.ts` | task | `triggerKey`, `boundsKey`, moved out of `update.ts` |
| `task/catch-up-options.ts` | task | Parsing `catchUp` and `catchUpWithin`, so `normalize.ts` (168 lines) stays small |
| `task/task-state.ts` | task | `TaskState` gains `coveredUntil`, `openSince` and `catchUpTried` |
| `store/memory-state-store.ts` | store | `createMemoryStateStore`, exported from `testing.ts` |
| `store/stored-task.ts` | store | `toStoredState` and `parseStoredTask`: the versioned JSON form |
| `store/contract/runs.ts`, `store/contract/state.ts` | store | `storeContract`, exported from `testing.ts` |
| `store/file-store.ts` | store | `FileStore`: the methods, wiring the parts below |
| `store/file-lease.ts` | store | Lease rules (J2) |
| `store/file-history.ts` | store | `runs.jsonl`: append, torn tail, index, compaction, cursors |
| `store/file-io.ts` | store | Atomic write, directory fsync, symlink and permission checks |
| `schedule/missed.ts` | schedule | `firstMissed` |
| `scheduler/persistence.ts` | scheduler | Claim with wait, restore, `touch`/flush with diffing, retry, lease timer, final save, release |
| `scheduler/open-occurrences.ts` | scheduler | The I table |
| `scheduler/catch-up.ts` | scheduler | `activate` (moved from `create-scheduler.ts`) with the decision in F and H |
| `scheduler/start-report.ts` | scheduler | The summary and warnings in G |
| `packages/store-sqlite/src/sqlite-store.ts` | (package) | `SqliteStore` |
| `packages/store-sqlite/src/schema.ts` | (package) | Schema, pragmas, version checks |
| `packages/store-sqlite/src/errors.ts` | (package) | Mapping `node:sqlite` errors |

**Also changed:**
- `planner.ts`: `arm(runtime, { after })`, `coveredUntil` and `occurrence` on fire;
- `runtime.ts`: `PendingRun.occurrence`, the open-occurrence counts, the first-plan cursor;
- `dispatcher.ts`, after the split: calls `onSkipped` and `onAttemptStart`;
- `pause.ts`, `update.ts`: `coveredUntil`, `openSince`, `touch`;
- `sequence.ts`, `settle.ts`: `onEnded`, `touch`, tracking `recordRun` promises;
- `api.ts`: async claim in `start()`, restore in `add()`;
- `create-scheduler.ts`: stop's new steps and fencing;
- `controls.ts`: `remove()`;
- `options.ts`: `claimTimeout`, the all-or-none check;
- `time/clock.ts`, `time/long-timer.ts`: `unref` per timer;
- `testing.ts`: the new exports, `simulateCrash`;
- `normalize.ts`, `task/types.ts`, `snapshot.ts`: the catch-up options;
- `run/types.ts`, `events/event-map.ts`, `run/query.ts`, `run-guards.ts`: the value objects.

**Guards:** the real-time guard allows everything this needs (`queueMicrotask`, `os.hostname`, `clock.setTimer`). The
import-layers guard covers only core; a new guard checks that store-sqlite imports only `node:*` and core's public
entry points.

**Package setup for store-sqlite** (AGENTS.md *Adding a package*):
- `package.json` with `exports`, `files`, `prepack` and `prepublishOnly` like core's;
- `tsconfig.json` with `references: [{ "path": "../core" }]`, and `tsconfig.test.json`;
- the root `workspaces` (after core) and root `tsconfig.json` references;
- the Vitest project;
- `ALLOWED_IMPORTS`;
- `npm install` to update the lockfile and the workspace link.

## Milestones

Each milestone ends in a review stop: committed, `npm run check` green, pushed by the maintainer, CI green.

| Milestone | Steps | What users get |
|---|---|---|
| **M1. State that survives** | 1–4 | With any state store (in tests, `createMemoryStateStore()`): pauses, counts, last runs, `times` and `pauseAfterFailures` survive a restart; leases; the start report. |
| **M2. Missed runs** | 5–7 | Open occurrences, `catchUp` and `catchUpWithin`, missed-run reports, intervals that keep their countdown. |
| **M3. FileStore** | 8–9 | Persistence to disk with core alone. Core 0.2.0 is released. |
| **M4. SQLite** | 10–12 | The new package, published by hand as 0.1.0. The plan is set to `done`. |

## Checklist

Each step is one commit. Each keeps `npm run check` green, updates the README, CHANGELOG (under *Unreleased*),
`docs/core/persistence.md`, `index.ts` and `api.types.ts` for what it adds, and ticks its own box.

1. [x] **Groundwork, no behaviour change.**
   - Split `dispatcher.ts` (`scheduler/dispatch-ends.ts`);
   - `task/trigger-key.ts`, used by `update.ts`;
   - the `RunTrigger` and `SkipReason` value objects, with `run/query.ts` and `run-guards.ts` deriving from them;
   - `storeContract` moved to `src/store/contract/`;
   - `Clock.setTimer` with `{ unref }`.
2. [x] **Store interface and saving.**
   - The optional methods and lease rules (B), the all-or-none check, `StoredTask`, `store/stored-task.ts`;
   - `TaskState.coveredUntil`, `openSince` and `catchUpTried` (stored, not yet used);
   - `createMemoryStateStore`;
   - `scheduler/persistence.ts`: touch, the diffing flush, the retry timer, tracking `recordRun` promises, the final
     save;
   - `STORE_LOCKED`.
   - The restart helper.
   - Tests: contract cases, the consistency property test, failing saves (one report, then a retry), stop's order,
     and existing timer-counting tests unchanged.
3. [x] **Leases and the lifecycle.**
   - Claim with wait and `claimTimeout`, the renewal timer, release, and fencing;
   - every concurrency case in C;
   - `simulateCrash`.
   - Tests for each.
4. [x] **Restore and the start report.**
   - E, trigger-key resets, the clock check, `STORE_INVALID`, newer entries left untouched, entries for tasks added
     later;
   - G, and the `update()` log line.
   - Tests: a restart keeps pause, counts and `times`; a changed trigger resets; malformed and newer entries.
5. [x] **Open occurrences (I) and `coveredUntil` (F, first part).**
   - `PendingRun.occurrence`;
   - `scheduler/open-occurrences.ts` with its hooks.
   - Tests for every row of I (retries and grace-period cancellations included), and every rule that sets
     `coveredUntil`.
6. [x] **Missed runs and `catchUp`.**
   - `schedule/missed.ts` with tables, DST cases and the window rule;
   - `catchUp` and `catchUpWithin` (normalize, snapshot, types);
   - `'catch-up'` and `'missed'`;
   - `scheduler/catch-up.ts`.
   - Tests: every row of F, and a catch-up run cut short twice: run once, then reported, never a restart loop.
7. [x] **Interval countdown (H).** `planner.arm` with a cursor. Tests for each bullet, and repeated restarts inside one
   interval.
8. [x] **FileStore.** J1 and J2, the contract, every lease case, corrupt and symlinked files, compaction, the
   read-only directory.
9. [x] **Example and docs.** `examples/core-persistence`, `docs/core/persistence.md` with the *Operating* section,
   README, the known limitations, every "until Phase 3". Then the release commit for core 0.2.0; the maintainer tags it.
10. [x] **store-sqlite package.**
    - The package setup in N, `SqliteStore`, schema, error mapping, the contract;
    - the source alias and the import guard.
11. [x] **Smoke test and example.** Two packages packed together, the cross-process restart, `examples/store-sqlite`.
12. [x] **Release prep.**
    - store-sqlite README, CHANGELOG, LICENSE;
    - `releasing.md` (first publish by hand, its trusted publisher);
    - root README, AGENTS.md.
    - The plan is set to `done`.

## Not in this phase

- Persisted `update()` overrides (decision 2): Phase 5.
- `catchUp: 'all'`, and a scheduler-wide default for `catchUp`.
- Persisting retries, queues and fan-in. Making up a child run that a crash cut short on its own.
- Several schedulers sharing one store on purpose (leader election, work sharing). Leases only keep a second one out.
- Pruning stored entries of tasks that no longer exist in the code (they're listed at start).
- An option to start fresh automatically when the store is unreadable.

## Changes while building

- **2026-12-21, step 1:** `storeContract` (its history part, `store/contract/runs.ts`) is exported from `/testing`
  already, so custom stores can use it before persistence ships. The state part (`state.ts`) joins it in step 2.
  `RunTrigger` and `SkipReason` became `const` objects internally; only their types are exported, as before.
- **2026-12-21, M1 (steps 2–4):**
  - **One commit for steps 2–4.** Saving needs a held lease (`saveTasks` checks the owner), and a save before restore
    would overwrite stored entries with fresh state, so the three steps only work together.
  - **Files:** `scheduler/persistence.ts` is the facade; the work is in `lease-keeper.ts` (claim with wait, renewal,
    losing the lease), `state-saver.ts` (touch, diffing flush, retry, final save) and `restore.ts` (E). The start line
    (G) is in `start-report.ts`. Shared lease rules for stores are in `store/lease.ts`. `persistence.ts` and
    `stored-task.ts` stay under 250 lines this way.
  - **The stored form also has `bounds`** (`boundsKey`), so step 5 can tell a bounds-only change at restore (F needs
    `coveredUntil = now` then). `v` stays 1: nothing has been released with it.
  - **The claim wait retries every 10 s,** not "or at the lease's expiry if sooner": `STORE_LOCKED` carries the expiry
    only in its message. At most 10 s later than the plan, well inside `claimTimeout`.
  - **No change counter for the diff:** each flush serializes every task. Fine for tens of tasks; revisit if a profile
    says so.
  - **The owner id** is `<host>:<pid>:<8 random hex>`, so `STORE_LOCKED` names where the holder runs without a separate
    host and pid in `LeaseRequest`.
  - **Every task is saved at the first flush after `start()` and on `add()`,** not only when its state changes, so the
    store lists every task from the first start and the consistency test holds for re-added tasks.
  - **`simulateCrash`** reaches the scheduler through a hidden method under a registered symbol, so it works across
    copies of the package without widening the public `Scheduler` type.
- **2026-12-21, M2 (steps 5–7),** one commit per step:
  - **`update()` may clear `catchUp` and `catchUpWithin`** (`null` only), not set them. Without that, a task with
    `catchUp` could never be switched to `after`, since a switch must clear the old kind's keys. A value is rejected
    with INVALID_ARGUMENT.
  - **Making up a run that was cut short doesn't count toward `times` again.** It was counted when it came due. Only a
    catch-up that covers a missed occurrence counts one (`countsTowardTimes` on the run). Counting every catch-up, as
    F said, would end a `times: 3` task after two real occurrences if the second one crashed.
  - **The open occurrence a restored task owes is put back into its open count** at activation, so `openSince` stays
    the earliest of everything open, whatever the process opens or closes next.
  - **"Cut short twice" has its own entry** in the missed-runs line. A new miss after it is decided as usual in the
    same start.
  - **`planner.arm(runtime, countdownFrom)`** takes the countdown start as a number, not a cursor object.
  - **The opening and closing hooks** are called from `dispatcher.submit` (open), `skipRun` and `endSequence` (close),
    so every way a request ends goes through one of them. The catch-up start hook runs in the dispatcher's launch.
- **2026-12-21, M3 step 8 (FileStore):**
  - **The previous holder is reported through `StoreClaim.tookOverFrom`** (`{ owner, renewedAt }`), and the scheduler
    logs the `warn`: a store has no logger. `createMemoryStateStore` sets it too. The owner id already names the host
    and pid.
  - **`release` deletes `lease.json`,** so a lease still there at claim always means a holder that didn't stop
    cleanly. The epoch therefore continues from the higher of `lease.json`'s and `state.json`'s.
  - **Temp files are named `<file>.<pid>-<random>.tmp`,** per store instance, not after the owner id: it contains `:`,
    which Windows doesn't allow in file names.
  - **Two more modules:** `store/file-state.ts` (reading and writing `state.json`) and `store/run-index.ts` (the per-task
    index and cursor rules, now shared with `MemoryStore`, whose behaviour is unchanged).
  - **History is re-read whenever `runs.jsonl` changed size,** so `history()` from a second instance on the same
    directory sees new runs. Only the lease holder (or a store that records runs) cuts a torn line or compacts; a
    reader never writes.
  - **A save reads `state.json` back and applies `put` and `remove` to it,** so the file is the only source of truth
    and an instance that didn't claim can't drop entries.
  - The symlink test runs where the OS lets the test make one (Linux CI; Windows only in developer mode), and the
    read-only-directory test on POSIX as a non-root user.
- **2026-12-21, M3 step 9:**
  - **The example simulates hours, not days.** Each lease renewal (every 10 simulated seconds) is a real, flushed
    write, so a simulated day on `FileStore` took 45 s on Windows. `persistence.md` says so and points long simulated
    tests at `createMemoryStateStore()`.
  - **Stopping in time also covers `pm2-runtime`'s auto-exit check,** which can end the container a few seconds into a
    stop whatever `kill_timeout` says (a stopping app doesn't count as online): run it with `--no-auto-exit`, or run
    `node` directly with an init process.
  - Core 0.2.0's release commit is this step's; the maintainer tags `core-v0.2.0`.
- **2026-12-21, after M3, before the 0.2.0 tag (FileStore speed):** a simulated day on `FileStore` took 5.6 s (hourly
  task) and 17 s (a run every minute) on Windows, against 0.1 s in memory. Three changes, measured on the same machine:
  - **A renewal sets `lease.json`'s modification time** (`utimes`, 0.05 ms) instead of rewriting and flushing the file
    (4 ms). `renewedAt` is read from the modification time; the file keeps `claimedAt` for people. A claim sets the
    time on the temp file before the rename, so a lease always arrives with its time.
  - **Files the store wrote itself aren't read again** while their inode, size and modification time are unchanged
    (`store/file-cache.ts`), so a renewal or a save doesn't re-read and re-parse `lease.json` and `state.json`.
  - **`flush: false`** (new `FileStoreOptions` field) skips fsync, for tests and data you can lose.
  - Result: 0.9 s (hourly) and 8.8 s (every minute) with the default, 3.6 s for the latter with `flush: false`.
- **2026-12-21, M4 step 10 (store-sqlite):**
  - **The lease rules are copied into the package** (`src/lease.ts`, about 30 lines): core's are internal, and exporting
    them would grow core's API for one caller. The shared `storeContract` keeps the two in step.
  - **Renewals and history inserts commit without a flush** (`synchronous = NORMAL` for that commit), saves with one
    (`FULL`). In WAL mode an unflushed commit can be lost in a power cut but never corrupts the file; a lost renewal only
    makes the lease look older, as with `FileStore`'s modification-time renewals. A simulated day with a renewal every
    10 s went from 15.4 s to 0.6 s.
  - **`flush: false`** (`NORMAL` for every commit), as in `FileStore`, and **`':memory:'`** as a path, for tests.
  - **Every table and index starts with `task_scheduler_`**, and the schema version lives in `task_scheduler_meta`
    instead of `PRAGMA user_version` (an application's migrations use that). A database with other tables is refused
    (STORE_INVALID) unless the store is given `shared: true`, which keeps its tables next to an application's. A
    shared database keeps the journal mode the application chose, and outside WAL every commit is flushed: there an
    unflushed commit can corrupt the file, application data included. The file's directory is created if missing.
  - `check-packages.ts` skips comments, since the package's doc comment shows an example import; the new
    `package-imports` guard checks sources and tests.
- **2026-12-21, M4 steps 11–12:** the smoke test also restarts across two processes on both stores. The store-sqlite
  README is its npm page and carries its operating notes (backups, network file systems, long readers); `persistence.md`
  gained *Choosing a store*. Phase 3 is done: core 0.2.0 and store-sqlite 0.1.0 wait for the maintainer to publish,
  core first.
