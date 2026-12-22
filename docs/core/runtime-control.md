# Runtime control

All of these are methods on the scheduler. Unknown task names throw `TaskSchedulerError` with code `UNKNOWN_TASK`.

## `trigger(name, options?): Promise<RunRecord | null>`

Runs the task now with `trigger: 'manual'`.

- **What it resolves with:**
  - the record of the final attempt, after any retries;
  - `null` if the run was skipped by `overlap` or dropped by `stop()`.
- **A failed run** still resolves; check `record.outcome`.
- **Works while the task is paused,** because pausing stops only automatic runs.
- **Children** run after a successful manual run, as after any other.
- **A dependent task triggered on its own** gets `ctx.input === undefined` (unless `input` is given) and an empty
  `ctx.chain`.
- **Rejects with `INVALID_STATE`** before `start()`, after `stop()`, and for a `disabled` task.

```ts
const record = await scheduler.trigger('fetch-rates');
if (record?.outcome !== 'success') console.warn('manual run did not succeed', record);
```

### Options: `{ args, input }`

```ts
await scheduler.trigger('report', { args: { to: 'me@example.com' } });  // ctx.args for this run
await scheduler.trigger('save', { input: rowsFromYesterday });          // replay a dependent task by hand
```

- **`args`** replaces `ctx.args`; **`input`** sets `ctx.input`. Both apply to this run and its retries, and stay with
  the run while it waits in a queue.
- **A key that is present overrides, even with the value `undefined`;** a missing key doesn't (checked with
  `Object.hasOwn`). Here you choose a value for a single run, so `undefined` is a valid choice.
- **`input` is only for tasks with `after`.** A scheduled task's `ctx.input` is always `undefined`, so `input` on it
  is rejected.
- **Not in history:** run records don't store the overrides, since `args` needn't be JSON-safe.
- Unknown keys or a non-object reject with `INVALID_ARGUMENT`.

## `settled(options?): Promise<void>`

Resolves once no work is pending anywhere in the scheduler:

- no attempt running (including the last attempt of a task that was removed meanwhile);
- no run waiting for a slot (`maxConcurrent`) or in a queue (`overlap: 'queue'`);
- no retry waiting for its timer.

Future schedule timers don't count, and neither do fan-in joins still waiting for a parent. Children that a finishing
run triggers do count, because they are asked for before the check.

```ts
await scheduler.trigger('import');
await scheduler.settled();               // the import's children have finished too
```

- **Before `start()` and after `stop()`** it resolves at once. **While stopping,** it resolves when `stop()` completes.
- **`{ signal }`** gives up waiting: the promise rejects with the signal's reason. A retry hours away, or an action
  that never returns, keeps `settled()` waiting until then, so pass one when that matters:
  `scheduler.settled({ signal: AbortSignal.timeout(30_000) })`.
- Bad options reject with `INVALID_ARGUMENT`.

It is named `settled` because `idle` already means two other things: the scheduler state before `start()`, and a
task's status.

## `pause(name)` and `resume(name)`

**Pausing stops a task's automatic runs.** Schedule ticks, the startup run and dependency runs are skipped with
`reason: 'paused'`.

**When a task is paused:**
- Its timer is disarmed (`nextRunAt` disappears from the snapshot).
- A pending retry is dropped; that sequence ends quietly with its failed attempt (children don't run or skip).
- Queued runs and runs waiting for a slot are dropped, each with a `run:skipped` event.
- A run already in progress finishes normally.

**Resuming plans the next run from now.** Runs missed while paused are **not** made up, not even with `catchUp`
(see [persistence](persistence.md#missed-runs-and-catchup)), and a run the pause cut short isn't owed any more. A task
paused before `start()` doesn't run on start, even with `runOnStart`.

Both methods are idempotent. They emit `task:paused` and `task:resumed`. `task:paused` comes before the `run:skipped`
events of the runs the pause drops.

`pauseGroup(group)` and `resumeGroup(group)` do the same for every task in a `group`. They return the names of the tasks
whose state changed.

## `update(name, patch): TaskSnapshot`

Changes a task in place, without removing it, and returns its new snapshot.

```ts
scheduler.update('sync', { schedule: { every: '5m' }, retry: null });      // null clears an optional key
scheduler.update('alert', { after: ['load', 'save'] });
scheduler.update('report', { schedule: null, after: 'load' });            // switch trigger kind
```

**The patch:**
- Any key of a task definition except `name`.
- **A missing key, or `undefined`, leaves it as it is,** so spreading an options object can't remove things by
  accident. This differs on purpose from `trigger()` options, where a present `undefined` is a value.
- **`null` clears an optional key:** `retry`, `timeout`, `group`, `args`, `overlap`, `when`, `pauseAfterFailures`,
  `runOnStart`, and `schedule` or `after` when switching kinds. So `args` can't be set to a literal `null` here.
- **`catchUp` and `catchUpWithin` can only be cleared,** to switch a task to `after`. They act only at `start()`, so a
  new value could never take effect: set them in the definition you `add()`.
- `args` is replaced whole, never deep-merged. `action: null` is rejected.
- **Switching between `schedule` and `after`** must clear the old kind's keys: `{ schedule: null, after: 'x',
  runOnStart: null }` (plus `catchUp: null` and `catchUpWithin: null` if set), or `{ after: null, when: null,
  schedule: … }`. Otherwise the error names the leftover key and
  shows the patch.

**All or nothing.** The result is validated like `add()`, and on a running scheduler the task graph is checked with
it (unknown parents, loops). If anything throws, nothing changes.

**What happens next depends on what changed:**

| Change | Effect |
|---|---|
| The trigger: a different schedule, trigger kind, `after` or `when` | Runs waiting in a queue or for a slot are dropped (`run:skipped`, reason `updated`). Half-collected fan-in is cleared. `times` counts from 0 again. The next run is planned from the new trigger. A retry already waiting stays. |
| Only the schedule's `from`, `until` or `times` | The next run is planned again. The occurrence count is kept: raising `times` from 4 to 6 after 3 runs gives 3 more. Queued runs stay. |
| Anything else (`action`, `args`, `timeout`, `retry`, `group`, `overlap`, `runOnStart`, …) | The planned run is left alone, so a window's random pick doesn't move. |

- **Which definition applies:** an attempt uses the definition that is current when it starts (action, timeout);
  `args` and `input` come with the run. A run in progress keeps its definition. Retry decisions use the `retry`
  policy current when an attempt ends, and a retry already waiting stays armed.
- **Planning:** cron, window and one-off schedules are planned again at once, even while the task is busy. An `every`
  task is planned now if it's free; otherwise when its current run ends, so `every` still counts from the end of a run.
- **A disabled task is enabled again,** which is how to recover from `NO_NEXT_RUN` or the runaway guard. If the cause is
  still there, it is disabled again with a fresh `scheduler:error`.
- **A paused task stays paused** and isn't planned until `resume()`.
- **Kept:** run count, last run, history and the `pauseAfterFailures` count.
- **`runOnStart`** applies at the next `start()`; changing it doesn't cause a run.
- Emits **`task:updated`** with the new snapshot.

**Errors:** `UNKNOWN_TASK`; `INVALID_STATE` while stopping or stopped; `INVALID_ARGUMENT` for a malformed patch;
`INVALID_TASK` or `ScheduleError` from validation; `UNKNOWN_PARENT` or `DEPENDENCY_CYCLE` from the graph check.

**When to use it:** to change a task while the process runs, without a deploy.
- **The app adapts itself:** a polling task hits a rate limit (HTTP 429), so the code calls
  `update('poll', { schedule: { every: '10m' } })`, and sets `'1m'` back once the API recovers.
- **Live configuration:** the app watches a config source (a database, remote config, a feature flag) and applies
  each change as it arrives.
- **During an incident:** a longer `timeout`, or no retries for a while, from an admin endpoint.

**A change lasts until the process restarts.** At every start, the definition your code passes to `add()` applies
again, even with a [state store](persistence.md): an action can't be stored, `args` may not be JSON, and a stored
change would silently override the code you just deployed. Pauses are different: they are state, not definition,
and a state store keeps them.

**To make a change outlive a restart,** keep it where your code reads its settings, and build the definition from
there:

```ts
const every = (await settings.get('poll.every')) ?? '1m';   // your own config source
scheduler.add({ name: 'poll', schedule: { every }, action: poll });

settings.onChange('poll.every', value => scheduler.update('poll', { schedule: { every: value } }));
```

## `remove(name)`

Takes a task out of the scheduler.

**What happens:**
- Its timer, queued runs and pending retry are dropped.
- A run in progress finishes and is recorded.
- History stays in the store, and the name can be used again.
- With a [state store](persistence.md), the task's saved state is deleted. Before `start()` it stays: the scheduler
  doesn't hold the store yet.
- `task:removed` is emitted.

**It refuses with `HAS_DEPENDENTS`** while another task runs `after` it. Remove the dependents first.

## `cancel(runId): boolean`

Aborts one attempt in progress.

- `ctx.signal` aborts.
- The run ends as `cancelled`, with the error "the run was cancelled by request", and is **not** retried.
- Children are skipped as `parent-failed`.
- Returns `false` if no attempt with that id is running.

Run ids come from `run:started` events, `ctx.run.id` and history.

## Statuses

`get(name).status` gives one value. When several apply, the earliest in this list wins:

| Status | Meaning |
|---|---|
| `disabled` | Switched off after a schedule error or a runaway loop; see `scheduler:error`. |
| `paused` | `pause()`d, or paused itself after `pauseAfterFailures` failures; `snapshot.pause.reason` says which. |
| `running` | An attempt is in progress. |
| `retrying` | An attempt failed and the next one is waiting. |
| `queued` | Waiting for a slot (`maxConcurrent`). |
| `done` | The schedule has no more runs. |
| `idle` | Waiting for its next run. |

## Snapshots

`get(name)` and `list()` return frozen snapshots. Durations are in milliseconds (the options take `'30s'`-style
durations; what the scheduler reports is numbers with `Ms`).

| Field | Meaning |
|---|---|
| `name`, `group` | The task's identity and label. |
| `trigger` | What triggers it: `{ kind: 'schedule', schedule, runOnStart }` or `{ kind: 'after', parents, when, fanIn }`. `describeTrigger(trigger)` puts it in words: "every 5 minutes", "after load (when it failed)". |
| `status` | See *Statuses* above. |
| `overlap` | The overlap policy. |
| `retry` | `{ attempts, delayMs, backoff, maxDelayMs, jitter }`, when set. |
| `timeoutMs`, `pauseAfterFailures`, `catchUp`, `catchUpWithinMs` | When set. |
| `runCount` | Attempts finished, of every outcome. |
| `consecutiveFailures` | Failed run sequences in a row, as `pauseAfterFailures` counts them. |
| `pause` | `{ reason: 'user' \| 'failures', at: Date }` while paused. |
| `nextRunAt` | When the next scheduled run is due. In the past for a moment while a run waits for a [state store's lease](persistence.md#one-scheduler-per-store) after a sleep. |
| `lastRun` | The latest finished attempt, of any outcome. |
| `lastSuccess`, `lastFailure` | The final attempt of the latest run sequence that succeeded, or that didn't. A sequence given up by `pause()`, `remove()`, `stop()` or the runaway guard doesn't set `lastFailure`. |

## History

```ts
const page = await scheduler.history({ task: ['fetch', 'save'], outcome: 'failure', limit: 50 });
for (const run of page.runs) console.log(run.task, run.error?.message);
if (page.next) await scheduler.history({ task: ['fetch', 'save'], outcome: 'failure', cursor: page.next });
```

`history(query)` returns one page, `{ runs, next? }`, newest first in the order runs were **recorded** (when they
finished).

| Filter | Meaning |
|---|---|
| `task` | A name, or a list of names. An empty list matches nothing. |
| `outcome` | `'success'`, `'failure'`, `'timeout'` or `'cancelled'`. |
| `trigger` | `'schedule'`, `'startup'`, `'dependency'`, `'manual'` or `'catch-up'`. |
| `since` | Runs that **started** at or after this `Date`. |
| `before` | Runs that **started** before this `Date` (exclusive; not `until`, which is inclusive on schedules). |
| `limit` | 1 to 1000; default 100. |
| `cursor` | A previous page's `next`. |

- **Paging:** pass a page's `next` as `cursor` to get the matching runs recorded before it. `next` is present only
  when there are more; when it's absent, you have them all. Runs recorded meanwhile don't shift the pages you haven't
  read yet.
- **The cursor is opaque:** the store makes it and reads it back. Changing filters between pages is allowed and means
  "older than that point, matching the new filters".
- **`since` and `before` are filters, not a way to page:** runs are recorded in finishing order, which differs from
  start order.
- A bad query, or a cursor the store didn't make, rejects with `INVALID_ARGUMENT`.
- The default `MemoryStore` keeps the last 100 runs per task (`historyLimit`). A cursor that points at runs it has
  dropped still works: it means "older than that".
