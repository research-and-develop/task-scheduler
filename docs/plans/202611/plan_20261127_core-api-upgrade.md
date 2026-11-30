---
type: plan
title: Core API upgrade
status: done
created: 2026-11-27
updated: 2026-11-30
scope: packages/core
related: [plan_20261127_phase-2-control.md, ../../core/schedules.md, ../../core/retries-and-overlap.md, ../../core/runtime-control.md]
---

# Core API upgrade

## Why

Phase 2 made the scheduler operable. Some gaps would still hit users early:
- nothing can run when a task fails;
- every error is retried;
- "the last Friday of the month" can't be written;
- a schedule can't be changed without removing the task;
- `ctx.input` is `unknown`.

This round closes those gaps in `packages/core` before Phase 3 (persistence). It also gathers the state Phase 3 will
persist into one JSON-safe object.

Version stays `0.1.0`, unreleased. Each step updates `CHANGELOG.md` under *unreleased*, and marks breaking changes as such.

The work is grouped in four areas:
- **A.** When a run fails
- **B.** Schedules
- **C.** Changing tasks at runtime
- **D.** Types and inspection

**Review:**
- Four independent reviews attacked the first draft: runtime semantics, schedule maths, API and types, and
  architecture.
- A fifth review attacked the rewrite for contradictions.
- All findings are folded in below.
- The `defineTask` typing was spiked under TS 7 with the repo's compiler settings and works as designed, including the
  emitted `.d.ts`.

## Decisions confirmed (2026-11-27)

The maintainer confirmed these after the reviews:
1. `times`, failure counts and paused state are kept per process until Phase 3, and the docs say so.
2. `when: 'succeeded' | 'failed' | 'finished'`.
3. Abandoned sequences end quietly: no children, not counted.
4. `nth` takes exactly one weekday.
5. Cron strings take only named weekdays for `#`: `FRI#3`, `FRI#L`.
6. `update()`: `undefined` leaves a key unchanged, `null` clears it.
7. No snapshot `description`. `describeTrigger()` is exported instead.
8. History paging is designed now (option B): an opaque sequence-number cursor, with `history()` returning
   `{ runs, next? }`.

## Words used below

- **Attempt:** one execution of the action. It produces one `RunRecord`.
- **Sequence:** an attempt and its retries.
  - A sequence **exists once its first attempt has started**. A run that is skipped, dropped or still queued before
    it starts is not a sequence.
- **Sequence end:** the sequence is over. It ends one of two ways:
  - **completed:** its final attempt finished and no retry follows;
  - **abandoned:** a retry was pending and was given up by `pause()` (by the user or by auto-pause), `remove()`,
    `stop()` or the runaway guard. **`update()` never abandons.**
- **Failed sequence:** a **completed** sequence whose last attempt ended other than `success` (`failure`, `timeout`
  or `cancelled`).
- **An abandoned sequence ends quietly:**
  - it triggers no children;
  - it isn't counted toward `pauseAfterFailures`;
  - it doesn't update `lastFailure`;
  - its `trigger()` promise still resolves with the failed attempt's record.
  - When the runaway guard abandons a sequence, the guard's own `scheduler:error` is the signal.

## Engine groundwork (lands first, no behaviour change)

These changes fix places where today's code is too loose to build A and C on. The review found all of them.

1. **One sequence-end path: `scheduler/sequence.ts` → `endSequence(runtime, run, final: FinishedRun | null, how)`.**
   - `how` is `'completed' | 'abandoned'`. Every place a run request ends goes through `endSequence`:
     - the normal end in `settleRun`;
     - `abandonRetries`;
     - the runaway guard tripping in `dispatcher.#start` (on a retry, a queued run, or a fresh attempt 1);
     - the "can't happen" `finished === undefined` branch in `#execute`.
   - Today the last two skip `finishSequence`, so the queue, `settled()` and the `trigger()` promise miss the end.
   - **`PendingRun` gains `previous?: FinishedRun`**, the failed attempt a retry follows. A retry dropped before it
     starts ends its sequence as `abandoned`, with `previous` as the final record.
   - **When `final` is `null`** (a queued run or attempt 1 dropped before starting, or `runTask` returned nothing),
     there was no sequence. `endSequence` then runs only the `settled(null)` callback, the queue step and the settled
     poke. It skips bookkeeping, children, auto-pause and re-arming.
2. **The run's input, chain and args are fixed when the run is submitted, not when it starts.**
   - `PendingRun` gains `input: unknown` and `args?: { value: unknown }`.
     - The wrapper is a presence flag: `trigger(x, { args: undefined })` overrides with `undefined`.
     - Without `args`, the attempt uses the definition's `args` as of when it starts.
   - `runTask` takes `input` from the request instead of calling `inputFrom(task.trigger, parents)` at start.
   - Queued runs and retries carry their own input, so an `update()` that changes the trigger can't mismatch them.
   - **The behaviour change is limited:** results are identical until `update()` (step 7) exists, because the trigger
     can't change between submit and start before then.
3. **Durable versus ephemeral runtime state: `task/task-state.ts`.**
   - It sits in the `task` layer so Phase 3's `store` can import the type (rule 9: `store` can't import `scheduler`).
   - `TaskRuntime` gets a `state: TaskState` object, plain and JSON-safe.
   - **Step 1 creates it with only the fields today's code uses (rule 8):** `paused`, `runCount`, `lastScheduledFor`,
     `lastRun`.
   - **Later steps add the rest:**
     - step 4 adds `occurrences`;
     - step 5 adds `consecutiveFailures`, `lastSuccess`, `lastFailure` and `paused: { reason, at }`.
   - Timers, counters of active and waiting attempts, retries, the queue, `joins` (they hold action results) and
     `recentStarts` stay ephemeral on `TaskRuntime`.
   - Phase 3 persists `TaskState` as-is. Snapshots and `update()` read from it.
   - **`pauseTask(runtime, reason)` moves to `scheduler/pause.ts`.** It's injected into `SettleDeps` so `endSequence`
     can auto-pause without importing `controls.ts`.
   - **The order on every path:**
     1. set `paused`;
     2. emit `task:paused`;
     3. `dropPending`.
   - Today the event comes after `dropPending`; the new order makes it come first.
4. **`TaskRuntime.task` becomes replaceable**, through `registry.replace(task, raw)`. The registry's definitions map
   and the runtime change together, so `children()` and `remove()` never see a stale graph.

## A. When a run fails

### A1. Dependents that run on failure: `when`

```ts
scheduler.add({ name: 'alert', after: 'load', when: 'failed', overlap: 'queue', action: ctx => notify(ctx.chain[0]) });
```

- **`when: 'succeeded' | 'failed' | 'finished'`** on a task with `after`. The default is `'succeeded'`, today's behaviour.
  - The values are past-tense verbs, not `RunOutcome` nouns, on purpose. `failed` means the sequence ended other than
    `success`: `failure`, `timeout` or `cancelled`. Using `'failure'` would wrongly suggest it excludes timeouts.
- **When each mode triggers** (judged at sequence end, so after retries):

  | `when` | One parent | Several parents (`after: [...]`) | `ctx.input` |
  |---|---|---|---|
  | `succeeded` | each succeeded sequence | join: every parent succeeded since the last run (today) | the result, or the record of results (today) |
  | `failed` | each failed sequence | **no join**: each failed sequence of any listed parent | always `undefined` |
  | `finished` | each sequence end | join: every parent finished, any outcome, since the last run | the result, or `undefined` for a parent that failed. Fan-in gives a record with **every** parent's key. |

- **Why `failed` doesn't join:** an alert shouldn't wait for an unrelated parent to fail as well. A handler sees what
  failed in `ctx.chain[0]`.
- **Join storage:**
  - `succeeded` keeps the latest succeeded link per parent. A failed sequence deletes that parent's entry and emits
    `run:skipped` (reason `parent-failed`), as today.
  - `finished` keeps the latest finished link per parent. A newer finish overwrites the entry. Two finishes of the same
    parent before a sibling finishes produce one run, using the latest.
  - A parent run that is skipped or never starts isn't a finish, so a `finished` join waits for it.
  - The condition is per task, not per parent. A single task can't mix conditions across its parents.
- **A `failed` child ignores succeeded sequences silently.** It isn't due, so there's no skip event.
- **Overlap:** two parents failing at the same moment trigger two runs. With the default `overlap: 'skip'`, the second
  one is skipped (`overlap`). The docs and the example recommend `overlap: 'queue'` for failure handlers. The default
  stays `skip` for consistency.
- **`ctx.chain` and `RunSummary` gain `outcome` and `error?`.** The chain now holds the finished runs that triggered this
  one, not only successes. This is breaking (0.x): code that assumed every entry succeeded must check `outcome`.
- **Abandoned sequences** (the parent was paused, removed or stopped while a retry was pending, or it tripped the runaway
  guard) trigger **no** children. See *Words used below*.
  - Pausing a task to stop it failing doesn't page the failure handler.
  - **While the scheduler is stopping**, `submit` drops every new run anyway.
- **The graph rules are unchanged:**
  - `when` edges count for cycle detection.
  - `remove()` still refuses with `HAS_DEPENDENTS`.

### A2. Errors that must not be retried

- **`new TaskFailure(message, { retryable: false })`.** Any thrown or returned error whose own `retryable` property is
  exactly `false` is also not retried. This is duck-typed like `exitCode`.
  - The property read sits in a `try/catch`, because a getter that throws must not break a run (rule 6).
  - `cause` is not inspected.
- **`toRunError` copies the flag as `RunError.retryable: false`.**
  - `shouldRetry` reads only `record.error?.retryable`, never the live `Error`. A Phase 4 worker or child-process
    executor returns serialized errors only, and this keeps working for them.
- **Unchanged:**
  - A timeout is the scheduler's own `TIMEOUT` error, so it's always retryable.
  - Cancelled runs are never retried.
- **A `retryOn` predicate is deferred.** It would need the live `Error`, which history doesn't keep and Phase 4
  executors can't pass along. Wrapping inside the action covers the need.

### A3. Pause after repeated failures: `pauseAfterFailures`

```ts
scheduler.add({ name: 'sync', schedule: { every: '1m' }, retry: { attempts: 3 }, pauseAfterFailures: 5, action: sync });
```

- **The option** is a whole number from 1 to 1000, set per task. Leave it out and the task never pauses itself.
- **What counts:**
  - `state.consecutiveFailures` goes up by one for each **completed** failed sequence, whatever triggered it:
    schedule, startup, dependency or manual. A run ended by `cancel(runId)` counts.
  - A succeeded sequence resets the count to 0.
  - **Abandoned sequences don't count,** because pause, remove, stop and the runaway guard are control actions, not
    failures.
  - **Nothing changes the count** while the task is paused, removed, or the scheduler isn't running. Sequences still
    running under `overlap: 'allow'` that finish after the pause neither reset nor raise it.
- **When the count reaches N,** the task is paused through the same code as `pause()`, with reason `failures`.
- **`task:paused` becomes `{ task, reason: 'user' | 'failures' }`.** This is breaking (0.x).
- **`resume()`:**
  - After reason `failures`, it resets the count to 0.
  - After reason `user`, it keeps the count, so pausing and resuming by hand doesn't wipe a streak.
  - `pause()` on a task that paused itself does nothing and keeps reason `failures`. `pauseGroup` doesn't list that task.
  - While a task is auto-paused, a successful manual run doesn't reset the count. The count is frozen while paused, as
    stated above.
- **If `update()` lowers `pauseAfterFailures` to the current count or below,** the task doesn't pause right away; it
  pauses at the next counted failure. Removing the option ends auto-pausing.

### Order inside `endSequence` (fixed, tested)

For a `completed` sequence:
1. **Bookkeeping:**
   - set `state.lastSuccess` or `state.lastFailure` (sequence level: the final attempt's record);
   - update `state.consecutiveFailures` (A3 rules). Note whether this sequence **was counted**.
2. **Children:** `triggerChildren` applies A1.
3. **The caller:** `run.settled?.(record)`, the `trigger()` promise.
4. **Auto-pause:** when this sequence was counted and the count is at least N, call `pauseTask(runtime, 'failures')`.
   - Other sequences it drops end as `abandoned`, quietly.
   - Because `paused` is already set, they can't count or pause again.
5. **Re-arm:** re-plan an `every` schedule if the task isn't paused, disabled or removed.
   - This comes after auto-pause, so a task that just paused doesn't emit `task:scheduled`.
6. **Queue:** start the next queued run if the scheduler is running and the task isn't busy, paused, disabled or
   removed.
7. **`settled()`:** poke the C3 waiters.

For an `abandoned` sequence: step 3, step 5 (unless the task was paused or removed, which is the usual case), and
steps 6–7. For `final = null`: steps 3 (with `null`), 6 and 7.

## B. Schedules

All schedule work stays pure (rule 1), bounded (rule 4), and goes through `time/calendar.ts` (rule 2). `matches()`,
`describeSchedule()`, the property sweep, an oracle test and the DST suite cover every new form.

### B1. Counting from the end of the month

- **Input in `daysOfMonth`:**
  - Strings take `'L'` (the last day) and `'L-n'` (n days before the last, 1 ≤ n ≤ 30). These work inside lists:
    `'1,15,L'`.
  - Numbers take `-1` to `-31`: `-1` is the last day. These work inside arrays: `[1, -1]`.
  - Ranges and steps can't use the end-of-month forms (`'L-3-L'`, `'L/2'`). The error says to list the values or use
    `nth`.
  - `'L-0'` is rejected; use `'L'`. A string `'-1'` is rejected with "write 'L' (or the number -1)".
- **Parsing:** a new `schedule/days-of-month.ts` holds `parseDaysOfMonth`.
  - It splits off the `L` forms and negatives before calling `parseField` for the rest.
  - `parseField` and its `/^\d+$/` grammar stay as they are.
  - `parseCanonicalCron` uses `parseDaysOfMonth` too, so canonical JSON with negatives loads.
- **Canonical form:** `daysOfMonth` may hold -31..-1 and 1..31. The list is sorted ascending (negatives first), with
  no duplicates, and a test pins the order. Values are a union: `[1, -1]` is the first and the last day.
- **Matching** (in `cronDayMatches`, the one function `matches` and `nextCron` share): day `d` matches -k when
  `d === daysInMonth − k + 1`.
- **Cron strings:**
  - `L` and `L-n` are accepted in the day-of-month field.
  - `LW`, `nW`, `L/2` and `L-3-5` each get a specific error.

### B2. Nth weekday of the month: `nth`

```ts
{ days: 'Fri', nth: 'last', hours: 17 }     // last Friday, 17:00
{ days: 'Tue', nth: [2, 4], hours: 9 }      // 2nd and 4th Tuesday
```

- **`nth` takes 1 to 5, `'last'`, or a list of those.** Each option has one spelling in the object form.
- **`nth` needs `days` set to exactly one weekday.**
  - The error, for example, reads: "`nth` picks the nth Friday, so `days` must be a single weekday; use one task per
    weekday".
  - This rules out `{ days: 'Mon-Fri', nth: 1 }`. Users would read that as "the first weekday", but it would mean
    the first of each weekday.
  - The rule can be loosened later without a breaking change.
- **Check order:**
  1. `nth` without `days` (including `'*'` and any 7-day spelling) gives the error above, not "is empty".
  2. `nth` with any `daysOfMonth` key, `'*'` included, is rejected: "use `nth` or `daysOfMonth`, not both".
  3. `nth` with `between` is rejected, because windows have no day-of-month.
- **`nth` is input shorthand only.** The parser turns it into `daysOfMonth`:
  - nth n becomes days `7(n−1)+1 … 7n`, so 5 becomes 29–31;
  - `last` becomes -7..-1.
  - The canonical form gains no field, existing canonical JSON stays valid, and the schedule hash stays stable.
- **Level:** `nth` sits at the day level (3) for the finest-field defaulting rule. `onlyKeys` for the cron-like form
  lists it.
- **Cron strings** accept only named weekdays here: `FRI#3` and `FRI#L`.
  - They become `days` + `nth` before the object-form parse.
  - Numeric forms (`5#3`, `5L`, `FRIL`) are rejected with "write FRI#3 / FRI#L". Quartz numbers Sunday as 1 and this
    scheduler numbers it as 0, so numbers would be off by one for someone coming from Quartz.
  - A bare `L` in day-of-week is rejected, with a note that Quartz reads it as Saturday.
  - `*#2` and `?#2` are rejected.
  - `MON#1,FRI#L` is rejected (one weekday only).
  - When `#` is used, day-of-month must be `*` or `?`.
  - A new step in `cron-string.ts`, `nthToken()`, handles `#`.
    - It **removes** the `daysOfMonth: '*'` key that `cronToFields` builds today, so the object-form rule above doesn't
      fire.
    - `parseDays` stays free of `nth`.
- **`describeSchedule`** recognises the canonical patterns: a single weekday whose `daysOfMonth` is exactly one or more
  aligned 7-day blocks, or -7..-1. It writes "on the last Friday" and "on the 2nd and 4th Tuesday".
  - The same applies when the user wrote `{ days: 'Mon', daysOfMonth: '1-7' }` directly. It now reads "on the first
    Monday", which is what it means.

### B3. One general check that a schedule can run

- **Today** `toCronSchedule` special-cases two things: a day that never exists in the given months, and February 29
  combined with a weekday. With `L`, `nth` and months, that no longer covers everything. For example, the 5th Monday of
  February happens once every 28 years.
- **Replacement: `schedule/reachability.ts`, `checkReachable(fields, path)`.**
  - It scans each day of the 28-year cycle 2024-01-01 … 2051-12-31 (10,227 days, a bounded `for` loop) against the day
    fields only.
  - **No match:** the existing `${path}.daysOfMonth` "never occurs in month …" error, with its message and path kept.
  - **Largest gap too long:** if the largest gap between matches, counting the wrap-around
    (`first + cycleDays − last`, so a single match is a full 28-year gap), is longer than `CRON_HORIZON_DAYS`, it
    rejects with the gap in years: "runs only once every 28 years".
- **Fast path:** the scan is skipped when `daysOfWeek` is all 7 days and every allowed month contains at least one
  listed day in 1..28 or -28..-1. That covers almost every schedule, so `parseSchedule` stays cheap. No memoising,
  because rule 7 bans module state.
- **Known limit, documented:**
  - The 28-year cycle holds for 1901–2099.
  - Across 2100, which isn't a leap year, `{ months: 'Feb', daysOfMonth: 29 }` has an 8-year gap and still hits
    `NO_NEXT_RUN` for cursors in 2097–2103. That's the same as today, and an existing test covers it.
- The existing tests for both old checks stay and must pass. New tests cover the single-match case, February 29, and
  the 5th weekday of February.

### B4. Windows that cross midnight

- **`between: '22:00-02:00'` is valid**, and `days` names the day the window **starts**:
  `{ between: '22:00-02:00', days: 'Fri' }` is Friday night into Saturday.
- **Canonical form:** a `window` with `endSec < startSec` is valid and means it ends on the next day.
  - `startSec === endSec` stays a single second.
  - `'22:00-00:00'` ends at 00:00:00 the next day.
  - `24:00` is not accepted. A full 24-hour window can't be expressed, and that's fine.
  - The "crosses midnight" error goes away, along with its test and the `endSec < startSec` check in `parseCanonical`.
- **`nextWindow`:**
  - The search starts one day before the cursor's day, because the cursor may be inside a window that began yesterday.
    `SEARCH_DAYS` becomes 9. A window is never longer than 25 hours, so one day back is enough.
  - The edges are `fromWallClock(day, startSec)` and `fromWallClock(addDays(day, 1), endSec)`.
  - The pick is uniform over the whole seconds that remain.
  - "Once per window" still compares `cursor.last` with the window's instants.
- **`matches` for an overnight window:** a match is either `sec ≥ startSec` on an allowed day, or `sec ≤ endSec` with the
  previous day allowed. A same-day window never uses the second branch.
- **DST:**
  - A window that crosses a change has an hour (in Lord Howe, 30 minutes) more or less to pick from.
  - A window lying wholly inside a spring-forward gap never matches by wall time. That's true today too, and the docs
    now say so.
  - Fall-back repeats are out of scope for `matches`/`nextWindow` agreement. The sweep already avoids transition
    regions.
  - The DST suite gets overnight cases across both changes, plus Lord Howe.
- **Sweep:** add `{ between: '22:00-02:00', days: 'Fri' }` and pass `cursor.last` in some cases. The sweep never passed
  `last` before.

### B5. Limited schedules: `from`, `until`, `times`

```ts
{ every: '1h', from: '2026-12-01T09:00', until: '2026-12-24' }   // until the end of Dec 24, local time
{ cron: '0 9 * * Mon', times: 4 }
```

- **Where they're allowed:** on every schedule form except `{ at }`. The canonical `once` keeps its `onlyKeys` as they
  are.
- **Parsing:** in a new `schedule/bounds.ts`, `parseBound` reads `from` and `until`:
  - a Date or epoch ms is taken as is;
  - an ISO date-time string is parsed as usual, where no offset means local time;
  - **a date-only string** (`'2026-12-24'`) means local midnight for `from`, and **the end of that local day** for
    `until`. `Date.parse` would read it as UTC midnight instead.
  - Wall-clock conversion goes through `calendar.ts`. `parseAt` is unchanged, and the docs mention the difference.
- **Inclusive bounds:** `until` must not be before `from`. A `until` in the past is not an error; the task is simply
  `done`.
- **Whole seconds:** for `cron` and `window`, `parseBound` rounds `from` up and `until` down to a whole second. A
  sub-second `from` such as 09:00:00.500 then can't let 09:00:00 through.
- **`runOnStart`** ignores `from` and `times`, but respects `until`: after `until`, the startup run isn't submitted. A
  startup run never counts as an occurrence.
- **`times`** is a whole number from 1 to 1,000,000.
- **Canonical form:**
  - `interval`, `cron` and `window` gain optional `from?`, `until?` (epoch ms) and `times?`.
  - They're **left out when not set**. A snapshot test of `JSON.stringify(parseSchedule(x))` for every form that
    exists today proves old schedules serialise exactly as before.
  - JSON written by the new version won't load in the old one. That's acceptable before 1.0.
- **Pure maths:** `ScheduleCursor` gains `count?: number`, the occurrences so far. `bounds.ts` wraps each kind's search:
  - **`interval`:** `after < from ? from : after + everyMs`. The first run is at `from`, and later runs count from the
    end of the previous one. A `from` in the past has no effect.
  - **`cron`:** the search starts from `max(after, from − 1)`.
  - **`window`:** windows are clamped to `[from, until]` **before** the random pick, so a window cut by `until`
    still produces a run inside it.
  - **All kinds:** the result is `null` when the next time would be after `until`, or `count ≥ times`.
- **Counting occurrences** (`state.occurrences`):
  - The planner adds one each time a **schedule timer fires**, before re-arming. Occurrences skipped by `overlap`
    count. Startup and manual runs don't.
  - With `times: n`, the n-th fire leaves `done = true` while that run may still be in flight. `done` means "no more
    occurrences", and `running` takes precedence in `statusOf` as before.
  - `every` re-arms in `endSequence`, so its `null` and `done` come at arm time. A test pins this.
- **Per process until Phase 3 (documented loudly):**
  - `occurrences`, `consecutiveFailures`, paused state and window "once per window" all live in memory, like every
    other runtime state today.
  - A restart counts `times` again from 0.
  - `TaskState` is shaped so Phase 3 can persist it without changes.
- **Previews:** `nextRuns()` passes `count = 0, 1, 2…`, so it shows the bounded series. `nextRun()` passes 0.
- **`matches()`** checks `from` and `until`. It can't check `times` without the count, and its doc says so.
- **`describeSchedule()`** appends `", from 1 Dec 2026 09:00"`, `", until the end of 24 Dec 2026"` (or a time when one
  is given), and `", once"` / `", 4 times"`.
- **Sweep:** add an interval with `from`, a cron with `until`, and a cron with `times`. For bounded schedules, `null` is
  allowed, replacing the blanket `not.toBeNull()`. Add `matches` false outside the bounds, and properties that `count`
  and the bounds are monotonic.

## C. Changing tasks at runtime

### C1. `update(nameOrRef, patch): TaskSnapshot`

```ts
scheduler.update('sync', { schedule: { every: '5m' }, retry: null });      // null clears an optional key
scheduler.update('alert', { after: ['load', 'save'] });
scheduler.update('report', { schedule: null, after: 'load' });            // switch trigger kind
```

- **`TaskPatch`:** every key of a task definition except `name`.
  - **`undefined` or a missing key means "leave it as it is",** so spreading an options object can't remove
    things by accident.
    - This deliberately differs from C2, where a key that is present with the value `undefined` overrides. Both
      sections say so, so nobody "fixes" one to match the other.
  - **`null` clears an optional key:** `retry`, `timeout`, `group`, `args`, `overlap`, `when`, `pauseAfterFailures`,
    `runOnStart`, and `schedule`/`after` when switching kinds.
    - So `args` can't be set to a literal `null` through `update()`. The docs say so.
    - `null` for `action` gives `INVALID_ARGUMENT`.
  - `args` is replaced whole, never deep-merged.
  - **Switching kinds also clears the old kind's keys:** `{ schedule: null, after: 'x', runOnStart: null }` or
    `{ after: null, when: null, schedule: … }`. If a leftover key remains, the error names it and shows the full patch.
- **Parsing:** `parseTaskPatch` in `task/patch.ts` rejects a non-object, `name`, and unknown keys with
  `INVALID_ARGUMENT`. It merges onto the task's raw definition, which only `scheduler/registry.ts` keeps, and runs
  `normalizeTask` on the result.
- **Atomic:**
  - When running, the graph check (unknown parents, cycles) runs on the graph with the replacement.
  - If parsing, normalizing or the graph check throws, nothing changes.
- **Which definition is used where** (one rule, documented):
  - **An attempt uses the definition that is current when the attempt starts** (action, timeout). Args and input come
    from its `PendingRun`.
  - **Retry decisions use the `retry` policy current at sequence end.**
  - A retry that is already pending stays armed. When it settles, the current policy decides what happens next.
  - A run in progress keeps the definition it started with.
- **Comparing triggers:** the canonical trigger is compared structurally, excluding `runOnStart`. The result is one of
  three cases.
  - **Changed trigger:** a different schedule (ignoring bounds), the trigger kind, `after` or `when`.
    1. Drop queued runs and runs waiting for a slot, emitting `run:skipped` with the new reason `updated`. Pending
       retries stay.
    2. Clear all `joins`.
    3. Reset `state.occurrences` and `state.lastScheduledFor`.
    4. Re-plan.
  - **Bounds-only change:** only `from`, `until` or `times` differ.
    - Re-plan, keeping `occurrences` and `lastScheduledFor`. Raising `times` from 4 to 6 after 3 occurrences gives 3
      more.
    - Queued runs and joins stay.
  - **Unchanged** (for example only `timeout` or `group` changed): the armed timer is left alone, so a window's random
    pick doesn't move.
- **Re-planning:**
  - For cron, window and one-off schedules: disarm, then re-arm at once, even while busy, because these re-arm when
    their timer fires and nothing else would arm them.
  - For `every`: re-arm at once if the task isn't busy. Otherwise `endSequence` re-arms it, so `every` still counts
    from the end of a run.
- **Disabled tasks:** any `update()` re-enables a disabled task by clearing `disabled`, `done` and `recentStarts`, then
  re-arms it. This is the way to recover from `NO_NEXT_RUN` or the runaway guard. If the cause is still there, the task
  is disabled again with a fresh `scheduler:error`.
- **`runOnStart`** takes effect at the next `start()`. Updating it doesn't cause a run.
- **Paused tasks** stay paused and aren't armed.
- **Kept:** `state.consecutiveFailures`, `runCount`, `lastRun`, `lastSuccess`, `lastFailure` and history.
- **Event:** `task:updated` with the new snapshot.
- **Errors:**
  - `UNKNOWN_TASK`;
  - `INVALID_STATE` while the scheduler is stopping or stopped;
  - `INVALID_ARGUMENT` for a malformed patch;
  - `INVALID_TASK` or `ScheduleError` from validation;
  - `UNKNOWN_PARENT` or `DEPENDENCY_CYCLE` from the graph check.
- **Not persisted until Phase 3.** `update()` changes the running process only. Phase 3 decides which wins after a
  restart, the code or a stored override, as part of schedule-hash invalidation. This is listed under *Phase 3 notes*.

### C2. `trigger(nameOrRef, { args, input })`

- **The options:**
  - `args` replaces `ctx.args` for this run and its retries;
  - `input` sets `ctx.input` (for example, to replay a dependent task by hand).
  - A **key that is there**, even with the value `undefined`, overrides. A missing key doesn't. This is checked with
    `Object.hasOwn`.
    - That differs from `update()` (C1) on purpose. Here you choose a value for a single run, so `undefined` is a
      valid choice.
- **Parsing:** `parseTriggerOptions` in `task/trigger-options.ts`. Unknown keys and non-objects give
  `INVALID_ARGUMENT`. `input` on a task with a `schedule` is rejected, because its `ctx.input` is typed `undefined`.
- **Where the overrides live:** both are stored on the `PendingRun` (groundwork 2). They survive queueing and retries,
  and an `update()` never replaces them. `ctx.chain` is empty for manual runs.
- **Not in history:** `RunRecord` doesn't record the overrides; args aren't guaranteed to be JSON-safe.
- **Phase 4:** the docs say args and input must be structured-cloneable for worker executors.
- **Types:** with a `TaskRef` (D1), `args` and `input` are typed. With a string they're `unknown`.

### C3. `settled(options?): Promise<void>`

- **What it waits for:** no attempt running, nothing waiting for a slot or queued by overlap, and no retry pending,
  across all tasks.
  - **Attempts in progress** come from the dispatcher's own count of running attempts (its `#controllers` map),
    which changes synchronously. That count also covers a **removed** task whose last attempt is still running.
    `#inFlight` lags by a microtask, so it isn't used.
  - **Slot waiters, queues and retries** are summed over `registry.all()`. A removed task has none left, because
    `remove()` drops them.
  - Future schedule timers don't count.
  - Half-collected fan-in joins don't count.
  - Children a finishing run triggers are submitted before the check, so they do count.
- **The name:** `idle` already means two other things (`SchedulerState`, `TaskStatus`).
- **Before `start()`** it resolves at once.
- **While stopping**, it resolves when `stop()` completes, even though `stop()` abandoned the retries.
- **After `stop()`** it resolves at once.
- **When it re-checks:** waiters live in `scheduler/settled.ts`, and the dispatcher pokes them after every place a
  counter goes down:
  - the end of `#execute` (after the slot is released);
  - `endSequence` step 7;
  - `dropPending`;
  - the `#start` early return;
  - `#skip`;
  - the slot waiter being dropped;
  - `remove()`.
- **`{ signal }`** rejects with the signal's reason. The docs warn that a retry hours away, or an action that never
  returns, keeps `settled()` waiting until then.

## D. Types and inspection

### D1. Typed tasks: `defineTask` and task refs

```ts
const load = defineTask({ name: 'load', schedule: { every: '5m' }, action: async () => fetchRates() });
const save = defineTask({ name: 'save', after: load, action: ctx => store(ctx.input) });        // ctx.input: Rates
const alert = defineTask({ name: 'alert', after: [load, save], when: 'failed', action: ctx => page(ctx.chain[0]) }); // input: undefined
scheduler.add(load).add(save).add(alert);
await scheduler.trigger(save, { input: rates });                                                 // typed
```

- **`defineTask(definition)` returns the same object,** typed as the definition plus `TaskRef<Name, Result, Args, Input>`.
  - `Name` is inferred as a literal (a `const` type parameter).
  - `Result` is the action's awaited return type.
  - `Args` is inferred from `args`, and defaults to `undefined` when there's none.
- **`after` accepts names, `TaskRef`s, or a list of either.**
  - At runtime, a ref is any object with a string `name`. `normalizeTask` reads only `.name`; anything else gives
    `INVALID_TASK`.
  - **The input type follows `after` and `when`:**
    - a single ref gives `Result`;
    - a list gives `{ [name]: Result }`;
    - a plain string gives `unknown`;
    - `when: 'failed'` gives `undefined`;
    - `when: 'finished'` makes each value `| undefined`.
- **`TaskRef`** carries its phantom types under a module-private `declare const … : unique symbol`. This is erasable
  syntax and emits a clean `.d.ts`.
- **Every method that takes a task name also accepts a ref:** `get`, `trigger`, `pause`, `resume`, `remove` and `update`.
  - `cancel` takes a run id, not a task, so it's not on the list.
  - With a ref, `trigger` options are typed.
- **`Scheduler` stays non-generic,** and `add()` keeps returning `this`.
  - The docs say that inline `add({ after })` keeps `ctx.input: unknown`; use `defineTask` for typing.
- **What the spike found:**
  - Overloads report only the last overload's error, so this becomes one signature with a conditional parameter type.
  - Test that a widened `name: string` makes the record key `string`.

### D2. A richer `TaskSnapshot`

New read-only fields:

| Field | Meaning |
|---|---|
| `consecutiveFailures` | A3's count |
| `pauseAfterFailures?` | The option |
| `lastSuccess?` / `lastFailure?` | The final attempt of the latest succeeded or failed **completed** sequence. Abandoned sequences don't set it. `lastRun` stays per attempt. |
| `pause?` | `{ reason: 'user' \| 'failures', at: Date }` while paused |
| `overlap` | The overlap policy |
| `retry?` | `RetrySettings { attempts, delayMs, backoff, maxDelayMs, jitter }`, a new public read type. The internal `RetryPolicy` stays internal. |
| `timeoutMs?` | The timeout |

- **`TaskTrigger`'s `after` variant gains `when`.**
- **No `description` field.** UI wording isn't data. Instead, `describeTrigger(trigger)` is exported next to
  `describeSchedule`: "every 5 minutes", "after load (when it failed)". It lives in `task/describe-trigger.ts`.
- **Units rule, added to AGENTS.md:** inputs take a `DurationInput` with no suffix, and outputs (records, snapshots) are
  numbers with `Ms`.

### D3. History filters

- **`RunQuery` gains:**
  - `trigger?: RunTrigger`;
  - `since?: Date` (`startedAt ≥ since`, inclusive);
  - `before?: Date` (`startedAt < before`, exclusive);
  - `task?: string | readonly string[]`.
  - `before` and `since` are deliberately not called `until`, which is inclusive on schedules.
- **Parsing:** `parseRunQuery` in `run/query.ts` checks the query (`limit` 1–1000, valid Dates, `since` before `before`)
  and throws `INVALID_ARGUMENT`.
- **The store gets a canonical query:** `StoreQuery { tasks?: readonly string[]; outcome?; trigger?; since?: number;
  before?: number; cursor?: string; limit: number }`.
  - The scheduler turns `RunQuery.task` (one name or several) into `tasks`.
  - `tasks: []` matches nothing.
  - `since` and `before` compare against `startedAt`; `MemoryStore` parses the ISO string to epoch ms.
- **Paging** (decided 2026-11-27, option B):
  - **Order:** results are newest first, in the order the runs were **recorded**, which is when they finished. Every
    store gives each record an increasing sequence number:
    - `MemoryStore` already has `seq`;
    - SQLite will use its auto-increment row id;
    - Phase 3's lock file keeps a single writer, so the numbers stay ordered.
  - **`history(query)` returns `HistoryPage { runs: RunRecord[]; next?: string }`.**
  - **`RunQuery` gains `cursor?: string`.** Passing the previous page's `next` returns the matching runs recorded before
    it.
  - **`next` is present only when older matching runs exist.** When it's absent there are no more. The contract tests
    pin this.
  - **The cursor is opaque.**
    - The store makes it and reads it back, so a store can change its internals later.
    - `MemoryStore`'s cursor carries the sequence number. A cursor that points at runs already evicted by
      `historyLimit` still works: it means "older than N".
  - **It pages by sequence (keyset).** That makes it stable under concurrent inserts, with no ties.
    - Changing filters between pages is allowed. It just gives "older than N, matching the new filters".
    - `since` and `before` are filters, not a paging tool. The docs say so, because start order and record order differ.
  - **Validation:** `parseRunQuery` checks only that `cursor` is a non-empty string of at most 512 characters. A cursor
    the store can't read gives `INVALID_ARGUMENT`; the contract suite checks this.
  - **`Store.listRuns(query: StoreQuery): StorePage | Promise<StorePage>`**, with `StorePage = { runs, next? }`. This
    breaks custom stores (0.x) once, and the interface then stays as it is through Phase 3.
  - **`history()` callers read `.runs`.** Every example that calls `history()` and the README update in the same step.
- **Contract suite:** `test/contracts/store-contract.ts` is a plain function `storeContract({ describe, it, expect },
  createStore)`. It doesn't import vitest, so it stays zero-dependency.
  - `test/store/memory-store.test.ts` runs it now.
  - Phase 3 exports it from `testing.ts`, so `store-sqlite` and third-party stores can run it. Vitest only collects
    `*.test.ts`, which is why the contract isn't a test file itself.
- **The contract suite covers paging:**
  - walking every page returns each matching run exactly once, in order;
  - runs recorded while paging don't shift older pages;
  - the last page has no `next`;
  - a bad cursor gives `INVALID_ARGUMENT`.

## Errors, events, exports

- **New error code:** `INVALID_ARGUMENT`, for a malformed argument to a scheduler method (an `update` patch, `trigger`
  options, a `history` query).
  - It needs a doc comment and a test that produces it.
  - The existing `RangeError`s stay where they are (constructor options, `MemoryStore`, `nextRuns`).
  - Step 6 introduces the code, because `trigger` options are the first place that uses it.
- **New `SkipReason`:** `updated`.
- **Events:**
  - New: `task:updated`.
  - Breaking: `task:paused` gains `reason`.
  - Breaking: `RunSummary` gains `outcome`/`error`, and the chain holds failures.
- **New exports:**
  - functions: `defineTask`, `describeTrigger`;
  - types: `TaskRef`, `TaskPatch`, `TriggerOptions`, `SettledOptions`, `DependencyCondition` (`'succeeded' | 'failed' |
    'finished'`), `PauseReason`, `RetrySettings`, `StoreQuery`, `StorePage`, `HistoryPage`, `TaskPausedEvent`.
- **Changed exports:**
  - the `TaskFailure` constructor options gain `retryable`;
  - `RunError` gains `retryable`;
  - `RunQuery` is widened, and `history()` returns a `HistoryPage` (breaking);
  - `Store.listRuns` returns a `StorePage` (breaking);
  - `ScheduleInput` gains `nth`, `from`, `until`, `times` and the `L` forms;
  - the canonical `Schedule` gains optional bounds.
- **Each export lands with its `index.ts` line and `test/types/api.types.ts` assertions in the same commit.**

## Module layout

**Current line counts** (the limit is 250 lines): dispatcher 234, create-scheduler 183, describe 165, fields 171,
settle 148, task/types 144, normalize 142, controls 135. Those files are split before they grow. Layers are checked
against rule 9.

| File | Layer | What it does |
|---|---|---|
| `schedule/days-of-month.ts` | schedule | `parseDaysOfMonth` (L forms, negatives). `fields.ts` keeps `parseField`/`parseDays`, and `cron-fields.ts` calls the new parser. |
| `schedule/nth.ts` | schedule | `nth` → `daysOfMonth` blocks, and the single-weekday check |
| `schedule/reachability.ts` | schedule | `checkReachable` (B3) |
| `schedule/bounds.ts` | schedule | `parseBound` and the bounds wrapper around a kind's search |
| `schedule/describe-days.ts` | schedule | Day, `nth` and `L` phrases, split from `describe.ts` |
| `task/define.ts` | task | `defineTask`, `TaskRef` and the input type helpers |
| `task/patch.ts` | task | `TaskPatch` and `parseTaskPatch` |
| `task/trigger-options.ts` | task | `TriggerOptions` and `parseTriggerOptions` |
| `task/snapshot.ts` | task | `TaskSnapshot`, `TaskStatus` and `RetrySettings` types, moved out of `task/types.ts` |
| `task/describe-trigger.ts` | task | `describeTrigger` |
| `run/query.ts` | run | `parseRunQuery`, `StoreQuery` |
| `task/task-state.ts` | task | `TaskState` and its initial value (JSON-safe, for Phase 3) |
| `scheduler/sequence.ts` | scheduler | `endSequence` and the A3 counting and auto-pause |
| `scheduler/pause.ts` | scheduler | `pauseTask`/`resumeTask`, shared by the controls and `endSequence` |
| `scheduler/children.ts` | scheduler | `triggerChildren` with `when`, split from `settle.ts` |
| `scheduler/settled.ts` | scheduler | The waiters behind `settled()` |
| `scheduler/update.ts` | scheduler | `update()`: parse, merge, validate, apply |
| `scheduler/api.ts` | scheduler | The `Scheduler` method wiring, moved out of `create-scheduler.ts` |

`dispatcher.ts` loses the skip messages and the runaway guard to `scheduler/run-guards.ts`, to make room for the
settled pokes.

## Milestones

Each milestone ends in a review stop: everything committed, `npm run check` green, the maintainer pushes and CI runs.

| Milestone | Steps | What users get |
|---|---|---|
| **M1. Engine groundwork** | 1 | Nothing visible. Run endings go through one path, `TaskState` exists, and the big files are split. This is the riskiest refactor, reviewed on its own. |
| **M2. Schedules** | 2–4 | `daysOfMonth: 'L'`, `nth`, `FRI#L`, windows that cross midnight, `from`/`until`/`times`. Pure maths, independent of M3. |
| **M3. Failures and runtime control** | 5–7 | `when: 'failed'`, `retryable: false`, `pauseAfterFailures`, `trigger` options, `settled()`, `update()` |
| **M4. Inspection and typing** | 8–10 | A richer snapshot, `describeTrigger`, history filters and paging, `defineTask`, `examples/core-failures`. The plan is set to `done`. |

## Checklist

Each step is one commit. Each keeps `npm run check` green, updates the package README, the CHANGELOG, the matching
`docs/core/` page, `index.ts` and `api.types.ts` for what it adds, and ticks its own box here.

1. [x] **Engine groundwork.**
   - `endSequence`, `PendingRun.input`/`args`/`previous`, `TaskState` with today's fields only, `registry.replace`,
     `pause.ts` with the paused-then-event-then-drop order, plus the file splits (`api.ts`, `run-guards.ts`,
     `children.ts`, `task/snapshot.ts`).
   - **Behaviour changes, each with a named regression test:**
     - the runaway guard on a retry now ends its sequence properly;
     - `task:paused` is emitted before dropped runs report `run:skipped`.
   - Computing input at submit gives the same results until step 7.
2. [x] **Day-of-month schedules (B1–B3).** Docs: `docs/core/schedules.md`, which also covers steps 3 and 4.
   - `L` and negatives, `nth`, the reachability scan, cron-string `L`/`#`, describe, and the split of `fields.ts` and
     `describe.ts`.
   - Tests: tables, an oracle test (a brute-force day walk compared with `nextRunAt` and `matches`), sweep entries, DST
     (`L` in February), and the canonical JSON snapshot.
3. [x] **Overnight windows (B4).** Tests include the DST suite and sweep entries with `last`.
4. [x] **Limited schedules (B5).**
   - `from`, `until` and `times`; `parseBound`; occurrence counting in the planner; previews; describe.
   - Tests include `from` inside a DST gap and date-only strings in every DST zone.
5. [x] **Failure handling (A1–A3).**
   - `when`, `RunSummary.outcome`/`error`, `retryable`, `pauseAfterFailures`, `task:paused` reasons, and the
     `endSequence` order.
   - New page `docs/core/dependencies.md` (`after`, `when`, fan-in), plus `docs/core/retries-and-overlap.md`.
   - Named tests for:
     - each row of the A1 table;
     - an abandoned sequence triggering **no** children;
     - auto-pause while another `allow` sequence is retrying;
     - pause during a retry not being counted;
     - stop not being counted;
     - `cancel` being counted;
     - the two `resume()` cases.
6. [x] **`trigger` options and `settled()` (C2, C3).**
   - Introduces `INVALID_ARGUMENT`.
   - Tests for every re-check point, `{ signal }`, stop, pause, and `remove()` with an attempt still running.
   - Docs: `docs/core/runtime-control.md`.
7. [x] **`update()` (C1).**
   - One test per bullet in C1. Named regressions for:
     - an update with queued dependency runs;
     - an update of an `every` task while it runs;
     - an update of a cron task while it's busy, or retrying, which must still be re-armed;
     - a change to bounds only;
     - a change to `runOnStart` only, which re-plans nothing;
     - an update that re-enables a runaway task.
   - Docs: `docs/core/runtime-control.md`.
8. [x] **Inspection (D2, D3).**
   - Snapshot fields, `describeTrigger`, `RunQuery` filters, `parseRunQuery`, `StoreQuery`, cursor paging
     (`HistoryPage`, `StorePage`), and the store contract including paging.
   - Update the examples and README that use `history()`.
9. [x] **Typed tasks (D1).**
   - `defineTask`, refs in `after` and in every method, `api.types.ts` (every row of the spike), and a smoke-test check
     of the `.d.ts`.
   - Docs: the typed-tasks section of `dependencies.md`.
10. [x] **Example.** `examples/core-failures`: a `failed` handler, auto-pause, `update`, `settled`, and `defineTask`.
    Add a row in `examples/README.md`, and check `git status` against the allowlist.

## Phase 3 notes

What this round leaves for persistence:
- **Persist `TaskState` per task.** Until then, `times`, `consecutiveFailures`, paused state and window
  "once per window" reset on restart. The docs say so wherever these features are described.
- **`update()` changes are in memory only.** Phase 3 decides which wins after a restart: the code's definition or a
  stored override. The schedule hash includes `from`, `until` and `times`.
- **Export `storeContract` from `testing.ts`.** The JSON and SQLite stores implement the paging contract from D3, with
  the SQLite row id as the sequence.

## Not in this round

- A `retryOn` predicate (A2 says why).
- `LW`/`W` cron syntax.
- `nth` across several weekdays.
- A scheduler-wide `pauseAfterFailures`.
- A generic `Scheduler<Tasks>`.
- Time zones per schedule (Phase 7). `ScheduleEnv` is the place a zone will go; nothing here reads the process zone
  except through `calendar.ts`.

## Changes while building

**2026-11-27 (M1, step 1):**
- **`PendingRun.previous` landed early,** in the Phase 2 fix `efe0345`: a retry waiting for a `maxConcurrent` slot and
  dropped by `pause()`/`remove()`/`stop()` resolved `trigger()` with `null`. Step 1 builds on it (`RetryRun`, `isRetry`).
- **`registry.replace(task)` takes no `raw` yet.** Nothing keeps the raw definition until `update()` needs it to merge
  patches (step 7, rule 8).
- **`pauseTask` takes no reason and isn't in `SettleDeps` yet.** Both arrive with auto-pause in step 5 (rule 8). The
  fixed order (paused, `task:paused`, then `dropPending`) is in place and tested.
- **The queue step isn't gated on `paused`.** Pausing empties the queue, so anything queued afterwards is a manual run,
  and manual runs ignore pause. Gating it would strand them. Regression test: "a manual run queued while the task is
  paused still starts when the current run ends".
- **Skips don't go through `endSequence`.** A run skipped when it's asked for (overlap, paused, queue-full,
  parent-failed) never was a sequence and changes no counter, so it only settles its caller with `null`. Runs dropped
  without a reason (`stop()`, `remove()`, the runaway guard) do go through it with `final = null`.
- **The "can't happen" branch in `#execute`** ends the request with `final = null` and then re-arms the task itself, so
  an `every` task can't silently stop.
- **`api.ts` holds `Scheduler`, `StopOptions` and `createApi`.** `stop()` and `activate()` stay in `create-scheduler.ts`,
  which wires the parts (98 lines). `dispatcher.ts` is 234 lines: the guard moved out, `#endUnstarted` came in.

**2026-11-27 (M2, step 2):**
- **The general reachability check rejects more than the two cases it replaces,** as designed. A single date plus one
  weekday in one month (1 January on a Monday: 2035, then 2046; 31 December on a Sunday; the last day of February on a
  Sunday) can go 6–11 years without a run. These used to be accepted and then disabled the task with `NO_NEXT_RUN` from
  some start dates. The CHANGELOG lists it under *Changed*.
- **`describeSchedule` writes ordinal words:** "on the second and fourth Tuesday of the month", "on the first and last
  Monday of the month". B2 showed both "2nd and 4th" and "the first Monday"; words read better next to "last". Days from
  the end use numbers: "the 3rd-to-last day", "the last 3 days".
- **The `fields.ts` split is `days-of-month.ts`:** `fields.ts` keeps `parseField`/`parseDays` unchanged (it now exports
  `sortedUnique`). `describe.ts` (116 lines) lost the day and month phrases to `describe-days.ts` (108).
- **`nth` without a single weekday** gets one message for every case (no `days`, `'*'`, several days), as B2's check
  order asks, without naming a weekday the user didn't write.
- **The property sweep got faster.** It looked for DST changes by stepping hour by hour from each cursor to its result,
  which for schedules that run every few years (February 29) cost most of the 30-second budget. It now finds the
  changes once per sweep and searches them. The whole-repo sweep went from about 33 s to under 8 s with three new
  entries, which explains the slow runs noted under M1.

**2026-11-27 (M2, step 3):**
- **`describeSchedule` for overnight windows:** "once between 22:00 and 02:00 the next day, starting on Friday"; without
  `days`, "once a day between 22:00 and 02:00 the next day".
- **The sweep's once-per-window check** asks every window again with `last` set to its run and requires the next run to
  be at least a day minus the window's length later, which is true only of a different window.
- **`isOvernight` lives in `next-window.ts`** and is shared by `matches` and `describe`.

**2026-11-27 (M2, step 4):**
- **`nextWindow` handles the bounds itself as well as through `nextWithinBounds`:** it clamps each window to
  `[from, until]` before the pick and returns `null` once windows start after `until`, so a search can't run off the end
  of its 8-day range and throw `NO_NEXT_RUN` for a schedule that has simply ended.
- **`runOnStart` past `until`:** the startup run is left out, and the task is planned at once (which finds no run and
  marks it `done`). Without that, an `every` task with `runOnStart` would wait for a startup run that never comes.
- **`BoundsInput` and `ScheduleBounds` are exported** as the input and canonical types of the bounds; `ScheduleInput`
  and `Schedule` use them.
- **The sweep checks with plain conditions and calls `expect` only on failure.** At close to a million checks, `expect`
  calls took most of the run: the sweep files went from about 25 s to 6 s. A deliberately broken once-per-window rule
  still fails it.
- **The status is `done` as soon as the last occurrence fires,** as planned; `statusOf` shows `running` first while that
  run is in progress. Tests pin both, and the `every` case where `done` arrives when the last run ends.

**2026-11-27 (M3, step 5):**
- **`lastSuccess` and `lastFailure` wait for step 8.** Nothing reads them until the snapshot shows them (rule 8), so
  step 8 adds them to `TaskState` and to bookkeeping in `endSequence` together. Step 5 adds `consecutiveFailures` and
  the pause reason.
- **`TaskState.paused` is `{ reason, at }` while paused and absent otherwise,** instead of a boolean next to a reason.
  One field can't disagree with itself, and it stays JSON-safe.
- **`SettleDeps.pause`** is built by the dispatcher around `pauseTask`, so `sequence.ts` doesn't import `controls.ts`
  or `pause.ts`.
- **`retryable` is read like `exitCode`:** a plain property read inside `try/catch`, so a getter on the prototype counts
  and a getter that throws is ignored.
- **`docs/core/dependencies.md`** takes over the fan-in section from `retries-and-overlap.md`, which links to it and
  gains the `pauseAfterFailures` section.

**2026-11-27 (M3, step 6):**
- **`settled()` re-checks at every place the plan lists,** and several overlap: `dropPending` ends retries through
  `endSequence`, which already pokes. Removing one of the duplicates doesn't fail a test. They stay, because the rule
  "whatever lowers a pending counter pokes" is easier to keep than a proof that a given poke is redundant.
- **Waiters only resolve while the scheduler is running.** Once `stop()` begins, the ones already waiting are released
  when it completes, and one asked for while stopping waits for `stop()` itself.
- **The "nothing pending" rule lives in `settled.ts` (`nothingPending`)**, keeping `dispatcher.ts` under 250 lines.
- **`settled()` options are checked too:** unknown keys or a `signal` that isn't an `AbortSignal` give
  `INVALID_ARGUMENT`, like `trigger()` options.

**2026-11-27 (M3, step 7):**
- **The registry keeps each task's raw definition** (a frozen shallow copy) next to the normalized one; `add()` and
  `replace()` take it, and `update()` merges patches onto it before running `normalizeTask` on the result.
- **`dropPending` gained `keepRetries`.** A trigger change drops queued runs and slot waiters with reason `updated`,
  but a retry stays wherever it waits, including one waiting for a slot.
- **Triggers are compared on their canonical JSON:** the schedule without its bounds, or `after` with `fanIn` and
  `when`. `runOnStart` is left out, so changing it alone plans nothing again.
- **An `every` task updated while busy** is disarmed rather than left on its old timer, and the run that keeps it busy
  plans it when it ends. That covers a manual run in progress while the old timer was still armed.
- **A patch that sets one trigger kind without clearing the other** gets the leftover-key `INVALID_ARGUMENT` too
  (`{ after: 'x' }` on a scheduled task names `schedule`), not only a leftover `runOnStart` or `when`.

**2026-11-30 (M4, step 8):**
- **The store contract asserts with `node:assert/strict`** and takes `{ describe, it }`, not `expect`. Node's assert is a
  built-in, so the contract stays free of test-framework dependencies and can run under any runner when Phase 3
  exports it.
- **`MemoryStore` cursors are `m:<seq>`**, read back with a strict pattern; anything else is `INVALID_ARGUMENT`.
- **`RunQuery` moved to `run/query.ts`** with `HistoryPage`, `StoreQuery` and `parseRunQuery`. `StorePage` lives in
  `store/store.ts`.
- **`since` must be strictly before `before`.** Equal values would always give an empty page, so they're rejected.
- **`lastSuccess` and `lastFailure` are set for every completed sequence,** even one that ends while the task is
  paused: they record what happened, unlike the failure count, which is a policy input.

**2026-11-30 (M4, step 9):**
- **`ctx.input` is typed `Result | undefined`, not `Result`.** A manual `trigger(save)` without `input` runs with
  `ctx.input === undefined`, so the type says so; the plan's example comment showed `Rates`.
- **`action` is declared as a method in the task definition types,** so a `defineTask` result, whose action takes a
  narrower `ctx`, is assignable to `add()`'s parameter. Inline definitions still get `ctx.input: unknown`.
- **One signature with a conditional parameter type,** as the spike found: `A` (the `after` type) defaults to `never`,
  which selects the scheduled shape. `@ts-expect-error` cases cover a schedule plus `after`, `when` without `after`,
  and a missing action.
- **Exports beyond `TaskRef`:** `TaskName` (the methods' parameter type), `AfterInput` (`after`'s type) and `InputOf`
  (the input rule, for users who type actions by hand). Each is part of a public signature.
- **The smoke test type-checks `defineTask` through the packed `.d.ts`,** including an `@ts-expect-error` on a wrong
  `input`, so the module-private phantom symbol is known to survive packing.

**2026-11-30 (M4, step 10):**
- **`examples/core-failures`** tells one story: a rates fetcher whose upstream goes down pages on-call through a
  `when: 'failed'` handler, pauses itself after three failed sequences, is pointed at a mirror with `update()` and
  resumed, then hits a 404 that `retryable: false` keeps from being retried. It also replays the child with typed
  `trigger()` input, waits with `settled()` and pages through `history()`. The plan is done.
