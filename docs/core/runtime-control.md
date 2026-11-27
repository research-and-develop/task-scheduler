# Runtime control

All of these are methods on the scheduler. Unknown task names throw `TaskSchedulerError` with code `UNKNOWN_TASK`.

## `trigger(name): Promise<RunRecord | null>`

Runs the task now with `trigger: 'manual'`.

- **What it resolves with:**
  - the record of the final attempt, after any retries;
  - `null` if the run was skipped by `overlap` or dropped by `stop()`.
- **A failed run** still resolves; check `record.outcome`.
- **Works while the task is paused,** because pausing stops only automatic runs.
- **Children** run after a successful manual run, as after any other.
- **A dependent task triggered on its own** gets `ctx.input === undefined` and an empty `ctx.chain`.
- **Rejects with `INVALID_STATE`** before `start()`, after `stop()`, and for a `disabled` task.

```ts
const record = await scheduler.trigger('fetch-rates');
if (record?.outcome !== 'success') console.warn('manual run did not succeed', record);
```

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
