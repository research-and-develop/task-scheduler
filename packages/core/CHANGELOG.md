# Changelog

## 0.1.0 (unreleased)

First release of the TypeScript rewrite.

### Added in Phase 2 (control and reliability)

**Schedules:**
- `daysOfMonth` and `months` fields (month names work). All fields must match, including both day fields.
- Cron strings: `{ cron: '0 9 * * Mon-Fri' }`, 5 or 6 fields, names, and `@hourly` … `@yearly`. A string that restricts both day fields is rejected.
- Dates that never exist (`{ daysOfMonth: 31, months: 'Feb' }`) are rejected when the task is added.
- `nextRuns(schedule, count)` and `describeSchedule(schedule)`.

**Tasks:**
- `retry: { attempts, delay, backoff, maxDelay, jitter }`. Each attempt is recorded (`RunRecord.attempt`, `ctx.run.attempt`), `run:retrying` is emitted, and children run after the final success.
- `overlap: 'skip' | 'queue' | 'allow'`.
- Fan-in: `after: ['a', 'b']` runs once all parents have succeeded. `ctx.input` is then `{ a, b }`.

**Scheduler:**
- `maxConcurrent` option. Runs over the limit wait with status `queued`.
- `trigger()`, `pause()`/`resume()`, `pauseGroup()`/`resumeGroup()`, `remove()`, `cancel(runId)`.
- New statuses `queued`, `running`, `retrying` and `paused`.
- Events `task:paused`, `task:resumed`, `task:removed`, `run:retrying`.
- Error codes `UNKNOWN_TASK` and `HAS_DEPENDENTS`.

### Changed in Phase 2

- Cron, window and one-off schedules plan their next run when the current one comes due, not when it finishes. A slow run no longer shifts them, and a tick during a run follows `overlap`; the default `skip` emits `run:skipped`.
- `RunRecord.parentRunId` is now `parentRunIds` (a list).
- `run:skipped` carries `trigger` and `parentRunIds?`, and its `reason` can also be `queue-full` or `paused`.
- `TaskTrigger` for dependent tasks is `{ kind: 'after', parents, fanIn }`.

### Added in the core API upgrade

**Schedules:**
- Days counted from the end of the month: `daysOfMonth: 'L'` (the last day), `'L-2'`, or negative numbers (`-1`). They
  mix with ordinary days: `'1,15,L'`, `[1, -1]`.
- The nth weekday of the month: `{ days: 'Fri', nth: 'last' }`, `{ days: 'Tue', nth: [2, 4] }`. `days` must be one weekday.
- Cron strings take `L` and `L-n` in day-of-month, and `FRI#3` / `FRI#L` in day-of-week. Numeric `#` forms are rejected,
  because Quartz numbers Sunday 1.
- `describeSchedule` says "on the last day of the month" and "on the last Friday of the month".
- `NthInput` type.
- Windows that cross midnight: `{ between: '22:00-02:00', days: 'Fri' }` is Friday night into Saturday. `days` names the
  day the window starts. Before, such a window was rejected.
- Limited schedules: `from`, `until` and `times` on every form except `{ at }`. A date-only `until` is the end of that
  local day. `times` counts occurrences in memory until Phase 3 (a restart counts from 0). The canonical form gains
  optional `from`, `until` and `times`, left out when not set, so existing schedules serialise exactly as before.
- `describeSchedule` appends the bounds: "every hour, from 1 Dec 2026 09:00, until the end of 24 Dec 2026", "…, 4 times".
- `BoundsInput` and `ScheduleBounds` types.

**Failure handling:**
- `when: 'succeeded' | 'failed' | 'finished'` on tasks with `after`. `'failed'` runs a failure handler each time a parent's
  run sequence fails (after retries), without waiting for other parents; `'finished'` runs either way. `ctx.input` is
  undefined for a parent that didn't succeed.
- `retryable: false` on `TaskFailure` (or any error) stops retries; the run's `error` records it.
- `pauseAfterFailures: n` pauses a task after n failed sequences in a row. `resume()` resets the count after such a pause.
- `DependencyCondition`, `PauseReason` and `TaskPausedEvent` types.

**Runtime control:**
- `trigger(name, { args, input })` sets `ctx.args` and `ctx.input` for one manual run and its retries.
- `settled({ signal })` resolves once no attempt is running and nothing is queued, waiting for a slot or waiting to retry.
- Error code `INVALID_ARGUMENT` for malformed arguments to scheduler methods.
- `TriggerOptions` and `SettledOptions` types.
- `update(name, patch)` changes a task in place: `undefined` leaves a key, `null` clears it. A new trigger drops queued
  runs (`run:skipped`, reason `updated`) and plans again; other changes apply from the next attempt. It re-enables a
  disabled task and emits `task:updated`. In memory only until Phase 3.
- `TaskPatch` type, `task:updated` event and skip reason `updated`.

**Inspection:**
- Snapshots show `overlap`, `retry` (in ms), `timeoutMs`, `pauseAfterFailures`, `consecutiveFailures`, `pause`
  (`{ reason, at }`), `lastSuccess` and `lastFailure`.
- `describeTrigger(trigger)`: "every 5 minutes", "after load (when it failed)".
- `history()` filters by several tasks, `trigger`, `since` and `before`, and pages with an opaque cursor.
- `RetrySettings`, `HistoryPage`, `StoreQuery` and `StorePage` types.

**Typed tasks:**
- `defineTask(definition)` returns the definition as a `TaskRef` carrying its name, result, args and input types.
  `after: ref` types the child's `ctx.input` (a record for a list, `undefined` for `when: 'failed'`).
- `after` takes refs as well as names, and `get`, `trigger`, `pause`, `resume`, `remove` and `update` take a ref.
  `trigger(ref, { args, input })` checks the options' types.
- `TaskRef`, `TaskName`, `AfterInput` and `InputOf` types.

### Changed in the core API upgrade

- **Schedules that can go more than about 5 years without a run are rejected by `add()`.** One check over a 28-year
  calendar cycle replaces the two special cases (a date that never exists, February 29 on a weekday). It also catches
  rarer combinations, such as 1 January on a Monday (2035, then 2046), which used to disable the task with `NO_NEXT_RUN`
  from some start dates.
- `describeSchedule` reads `{ days: 'Mon', daysOfMonth: '1-7' }` as "on the first Monday of the month".
- **Breaking:** `task:paused` carries `{ task, reason }`, with reason `'user'` or `'failures'`.
- **Breaking:** `ctx.chain` entries (`RunSummary`) gain `outcome` and `error`, and with `when: 'failed'` or `'finished'`
  the chain can hold runs that didn't succeed. Code that assumed every entry succeeded must check `outcome`.
- `TaskTrigger` for dependent tasks gains `when`.
- **Breaking:** `history(query)` returns a page, `{ runs, next? }`, instead of an array, and rejects a bad query with
  `INVALID_ARGUMENT`. Read `.runs`.
- **Breaking:** `Store.listRuns` takes a `StoreQuery` (`tasks` as a list, times in epoch ms, `limit` always set, an
  opaque `cursor`) and returns a `StorePage`. Custom stores must page by an increasing sequence number.

- **A given-up retry ends its sequence quietly.** When `pause()`, `remove()`, `stop()` or the runaway guard drops a
  pending retry, `trigger()` resolves with the failed attempt, and the task's children neither run nor get a
  `parent-failed` skip. Before, they got the skip, even during `stop()`.
- **`task:paused` comes first.** It is emitted before the `run:skipped` events of the runs that the pause drops.

### Fixed in Phase 2

- A retry that was waiting for a free slot (`maxConcurrent`) and got dropped by `pause()`, `remove()` or `stop()` made
  `trigger()` resolve with `null` and emitted a stray `run:skipped`. Its sequence now ends with the failed attempt, as for
  a retry still waiting on its timer.
- When the runaway guard tripped on a retry, `trigger()` resolved with `null`. It now resolves with the failed attempt.
- `describeSchedule` said "between 09:00 and 17:59" for once-an-hour schedules such as `{ cron: '0 9-17 * * *' }`. It
  now says "every hour from 09:00 to 17:00".

### Added

**Scheduler:**
- `createScheduler()`: independent instances (no singleton).
- Chainable `add()`, `start()`, `stop()` with a grace period, `get()`, `list()`, `history()`, typed `on()` events, and `Symbol.asyncDispose`.

**Schedules:**
- `every` (fixed delay; durations like `'5m'`, `'1h30m'`).
- Cron-like `days/hours/minutes/seconds` with lists, ranges and steps.
- `between` (random time in a daily window).
- `at` (one-off).

**Tasks:**
- Dependent tasks with `after`. They receive the parent's result as `ctx.input`, the full chain as `ctx.chain`, and the run details as `ctx.run`.
- Per-task `timeout` with an `AbortSignal` (`ctx.signal`); the scheduler stopping also aborts it.

**Supporting APIs:**
- Structured logging via a per-scheduler `Logger` (`consoleLogger`, `silentLogger`).
- Run history via a pluggable `Store` (default `MemoryStore`).
- `nextRun()` and `parseSchedule()` for previewing and validating schedules.
- `/testing` subpath: `createFakeClock()` and `seededRandom()`.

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
