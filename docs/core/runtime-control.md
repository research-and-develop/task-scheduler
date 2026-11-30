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

**Resuming plans the next run from now.** Runs missed while paused are **not** made up; catch-up of missed runs comes with
persistence in Phase 3. A task paused before `start()` doesn't run on start, even with `runOnStart`.

Both methods are idempotent. They emit `task:paused` and `task:resumed`. `task:paused` comes before the `run:skipped`
events of the runs the pause drops.

`pauseGroup(group)` and `resumeGroup(group)` do the same for every task in a `group`. They return the names of the tasks
whose state changed.

## `remove(name)`

Takes a task out of the scheduler.

**What happens:**
- Its timer, queued runs and pending retry are dropped.
- A run in progress finishes and is recorded.
- History stays in the store, and the name can be used again.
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
| `paused` | `pause()`d. |
| `running` | An attempt is in progress. |
| `retrying` | An attempt failed and the next one is waiting. |
| `queued` | Waiting for a slot (`maxConcurrent`). |
| `done` | The schedule has no more runs. |
| `idle` | Waiting for its next run. |
