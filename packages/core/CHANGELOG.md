# Changelog

## 0.2.0 (2026-12-21)

Persistence. Nothing changes for a scheduler without a state store: the default store keeps run history in memory,
as before. Pass `new FileStore({ dir })` to keep task state across restarts.

### Added

- **Task state can survive restarts.** A state store (a `Store` with `claim`, `renew`, `saveTasks` and `release`)
  keeps pauses, run counts, `times`, failure streaks and last runs. `start()` restores them; changes are saved as
  they happen and once more at `stop()`. The code's definition still wins: only state is restored, and a task whose
  trigger changed starts its schedule counts over.
- **`FileStore`:** a state store in a directory, built on `node:fs` alone: `new FileStore({ dir: './data/scheduler' })`.
  `state.json` is replaced atomically, history is appended to `runs.jsonl` and compacted as it grows (`historyLimit`
  runs per task, default 100), and the lease is kept in `lease.json` (a renewal only sets its modification time).
  `flush: false` skips fsync, for tests and data you can lose. Schedulers starting at the same moment take turns
  through `claim.lock`. On Windows, a file another program has open for a moment (antivirus, a backup) is tried again.
- **One scheduler per store,** through a lease renewed every 10 s. A second scheduler waits in `start()` for up to the
  new `claimTimeout` option (default `'2m'`), then rejects with `STORE_LOCKED`. A scheduler that loses its lease
  reports `STORE_LOCKED`, cancels its runs and stops at once; a store may refuse a history record that way too. After a
  sleep, a blocked event loop or a clock change it renews first: it carries on if nobody took over, and starts nothing
  that came due if somebody did. Taking over from one that crashed is logged as a `warn` (`StoreClaim.tookOverFrom`).
- **`stop()` always ends, and says what was lost.** The final save is tried three times and reported if it fails. A store
  that doesn't answer is waited for only for the rest of the grace period (5 to 30 s).
- **Missed runs are made up or reported.** With a state store, runs that came due while the scheduler was down, and a
  run a crash or `stop()` cut short, are found at `start()`. The new task option `catchUp: 'once'` makes them up with
  one run (trigger `catch-up`); `catchUpWithin` limits that to recent ones. With the default `catchUp: 'skip'`, they
  are reported: one start-report line and `run:skipped` with reason `missed`. A catch-up run is tried at most once, so
  a run that crashes the process can't put it in a restart loop. Windows are made up only once they have fully passed.
- **`every` keeps its countdown across restarts.** With a state store, the next run is counted from the end of the
  last one, not from the restart: an `every: '1d'` task restarted every few hours still runs daily. A countdown that
  ran out while stopped is a missed run, decided by `catchUp`.
- New error codes `STORE_LOCKED` and `STORE_INVALID` (a stored entry that can't be read, or was written by a newer
  version).
- **Stored data survives upgrades, downgrades and rolling deploys.** Every stored format has a version. An older
  scheduler writes back the fields it doesn't know and never overwrites an entry only a newer one can read. One field
  that can't be read no longer costs the whole entry: a task with an unreadable pause stays paused.
- **Stores are given at most 2,048 characters of an `error.message` and 8,192 of an `error.stack`,** in history and in
  saved state, so one failure can't fill the store. This includes `history()` with the default in-memory store; events
  and logs carry them in full.
- `/testing`: `createMemoryStateStore()` and `simulateCrash(scheduler)`, and `storeContract` checks the state rules
  too.
- `start()` called again while it waits for the store returns the same promise.
- **`storeContract` in `/testing`:** the tests every `Store` must pass (ordering, filters, paging, cursors), for
  anyone writing their own store. It takes the runner's `describe` and `it`, so it works with Vitest, Jest or
  `node:test`.
- `Clock.setTimer(at, callback, { unref })`: a timer that doesn't keep the process alive on its own. `systemClock()`
  honours it; a custom clock may ignore it.
- `Clock.setTimer(at, callback, { elapsed })`: a timer that waits its delay whatever the wall clock does meanwhile (an
  NTP correction, a manual change), for housekeeping that must keep its pace. A custom clock may ignore it, and its
  timers then move with the wall clock.
- **The fake clock can sleep and change time:** `clock.jump('5m')` lets time pass with nothing firing on the way, then
  fires what came due, late (a laptop asleep, a paused VM); `clock.setTime(date)` sets the wall clock either way. Its
  timers now behave like `systemClock`'s after a wall-clock step: each waits its delay, and a wall-clock timer also
  waits for its time on the new clock.

### Breaking

- **New values in two unions:** `RunTrigger` gains `'catch-up'` and `SkipReason` gains `'missed'`. Code with an exhaustive
  `switch` over either needs a case for them.
- **A custom `Store` with some, but not all, of `claim`, `renew`, `saveTasks` and `release`** (methods it had for its
  own reasons) now makes `createScheduler()` throw a `TypeError`. With all four it is treated as a state store.
- **Requires Node.js 24 or newer** (was 22.12). Node 22 reaches its end of life in April 2027, and persistence (next)
  builds on `node:sqlite`, which works without a flag or a warning on every Node 24. On Node 22, stay on 0.1.x.

### Changed

- **Errors outside runs are logged in full.** The `error` log entry for anything reported as `scheduler:error` now
  has the error in `meta.error` and, when it wraps another one, that error in `meta.cause`. The cause's message is added
  to the text: `the store failed to record a run: disk full` instead of `the store failed to record a run`.
- `consoleLogger()` also prints a `meta.cause` stack, after `Caused by:`.
- **Docs:**
  - The README says which event listeners are still worth keeping once a logger sees every problem.
  - `update()`: when to use it, why a change lasts only until restart, and how to keep one in your own config.
  - [docs/core/persistence.md](https://github.com/research-and-develop/task-scheduler/blob/master/docs/core/persistence.md):
    persistence, missed runs, `FileStore`, and running it: Docker volumes, stopping in time (Docker, `pm2-runtime`,
    systemd), resetting state, backups.
  - A new example, `examples/core-persistence`: a restart on a `FileStore` with a missed run made up.

## 0.1.1 (2026-12-04)

- **Failure log entries carry the error.** The scheduler's `error` entry for a failed, timed-out or cancelled run now has
  the run's error (`name`, `message`, `code`, `stack`) in `meta.error`, so a logger alone can report it in full.
- `consoleLogger()` prints a `meta.error.stack` as lines below its entry, instead of inside the `meta` object.
- An empty string in a schedule field (`seconds: ''`, often an unset environment variable) now gets an error that says
  to leave the field out or use `'*'`, instead of `can't read ""`.
- **Docs:**
  - The README lists what the scheduler logs at each level.
  - The quick start exits the process after `stop()` on SIGTERM.
  - The migration guide covers empty fields, which the old scheduler read as `*`.

## 0.1.0 (2026-11-30)

The first release: a TypeScript rewrite of the previous JavaScript scheduler, with no runtime dependencies. Moving from
the old scheduler? See
[Migrating from the previous scheduler](https://github.com/research-and-develop/task-scheduler/tree/master/packages/core#migrating-from-the-previous-scheduler).

### Scheduler

- `createScheduler()` makes independent instances; there is no singleton.
- `add()` (chainable), `start()`, `stop({ gracePeriod })` and `Symbol.asyncDispose`.
- Typed events through `on()`: `scheduler:*`, `task:*` and `run:*`, with listener errors reported as `scheduler:error`.
- `maxConcurrent` caps how many runs execute at once; runs over the limit wait with status `queued`.
- `add()` checks every definition and throws `ScheduleError` (with a `path`) or `TaskSchedulerError` (with a `code`).

### Schedules

- **Forms:** `{ at }` (one-off), `{ every: '5m' }` (fixed delay after each run), cron-like fields
  (`days`, `hours`, `minutes`, `seconds`, `daysOfMonth`, `months`), cron strings (`{ cron: '0 9 * * Mon-Fri' }`, 5 or 6
  fields, `@hourly` … `@yearly`) and random-time windows (`{ between: '22:00-02:00', days: 'Fri' }`, which may cross
  midnight).
- **Fields:** lists, ranges, steps and names. Finer fields left out default to 0: `{ hours: 10 }` runs once, at 10:00:00.
- **Days from the end of the month:** `daysOfMonth: 'L'`, `'L-2'` or `-1`; in cron strings, `L`, `L-n` and `FRI#3` /
  `FRI#L`.
- **The nth weekday:** `{ days: 'Fri', nth: 'last' }`, `{ days: 'Tue', nth: [2, 4] }`.
- **Limits:** `from`, `until` and `times` on every form except `{ at }`.
- Cron, window and one-off schedules plan their next run when the current one comes due, not when it finishes, so a slow
  run doesn't shift them.
- A schedule that can go more than about 5 years without a run, such as 31 February, is rejected when the task is added.
- Daylight saving: a time that doesn't exist runs at the shifted-forward instant, and a time that occurs twice runs once.
- **Helpers:** `nextRun()`, `nextRuns()`, `parseSchedule()` and `describeSchedule()` ("every hour from 09:00 to
  17:00", "on the last Friday of the month").

### Tasks

- `args`, `group`, `runOnStart` and `timeout`. A timed-out or stopped run is aborted through `ctx.signal`.
- `ctx` holds `args`, `input`, `signal`, `task`, `run` (`id`, `attempt`, `trigger`, `scheduledFor`, `startedAt`),
  `chain` and `log()`.
- **Outcomes:** a returned value is a success, and a thrown or returned `Error` is a failure. `TaskFailure` carries an
  `exitCode`, and `retryable: false` on it (or on any error) stops retries.
- **Retries:** `retry: { attempts, delay, backoff, maxDelay, jitter }`. Each attempt is recorded, and `run:retrying` is
  emitted.
- **Overlap:** `overlap: 'skip' | 'queue' | 'allow'` decides what happens when a run comes due while one is running.
- `pauseAfterFailures: n` pauses a task after n failed run sequences in a row.

### Dependencies

- `after: 'load'` runs a task when `load`'s run sequence ends, with its result as `ctx.input` and the parent runs as
  `ctx.chain`.
- **`when`:** `'succeeded'` (the default), `'failed'` (a failure handler that runs once per failed sequence) or
  `'finished'` (either way).
- **Fan-in:** `after: ['a', 'b']` runs once every parent has succeeded (or finished) since the task's last run;
  `ctx.input` is then `{ a, b }`.
- Unknown parents and loops are rejected, and a dependent task can't also have a schedule.

### Typed tasks

- `defineTask(definition)` returns the definition as a typed `TaskRef`. `after: ref` types the child's `ctx.input` as
  the parent's result.
- Every method that takes a task name also takes a ref, and `trigger(ref, { args, input })` is type-checked.

### Runtime control

- `trigger(name, { args, input })` runs a task now, and resolves with its final attempt.
- `pause()`, `resume()`, `pauseGroup()`, `resumeGroup()`, `remove()` and `cancel(runId)`.
- `update(name, patch)` changes a task in place: `undefined` leaves a key, and `null` clears it.
- `settled()` resolves once nothing is running, queued or waiting to retry.

### Inspection

- `get()` and `list()` return snapshots: status, next run, settings in ms, `consecutiveFailures`, `pause`
  (`{ reason, at }`), `lastSuccess` and `lastFailure`.
- `history({ task, outcome, trigger, since, before, limit, cursor })` returns finished runs one page at a time, newest
  first.
- `describeTrigger()`: "every 5 minutes", "after load (when it failed)".
- **Logging:** a per-scheduler structured `Logger` (`consoleLogger`, `silentLogger`), plus `ctx.log()` inside actions.
- **Stores:** a pluggable `Store` for run history; the default is `MemoryStore`.

### Testing

- The `/testing` subpath exports `createFakeClock()` and `seededRandom()`, to run days of schedules in milliseconds.

### Known limitations

- **Everything is kept in memory.** After a restart, history, `times` counts, pauses, `update()` patches and pending
  fan-ins start over, and missed runs aren't caught up. Persistence is planned for the next release.
- **Timeouts are cooperative.** An action must watch `ctx.signal`; synchronous CPU-heavy work blocks the scheduler.

### Fixed (compared with the previous JavaScript scheduler)

**Freezes:**
- A `timeBetween` window that already passed today no longer loops forever.
- The same applies on the last day of a month.
- Short day names (`Mon,Wed`) and unreadable field values no longer cause an infinite loop.
- `days` given as an array is honoured.

**Retries and timers:**
- A run-on-start task that throws is no longer re-run in a tight loop.
- Delays longer than 24.8 days no longer fire immediately.

**Dependencies:**
- A dependent task can no longer also run at startup.
- Dependency loops are rejected.

**Behaviour:**
- Missing finer cron fields default to 0 (`{ hours: 10 }` runs once, not every second for an hour).
- Returned and thrown errors are both reported as failures.
