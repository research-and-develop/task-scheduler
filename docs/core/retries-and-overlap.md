# Retries, overlap and concurrency

## Run sequences and attempts

A **run sequence** starts when a task is due: by its schedule, at startup, after its parents, or through `trigger()`.
It is made of one or more **attempts**.

- Each attempt is its own `RunRecord`, with `attempt: 1, 2, …`.
- Each attempt emits `run:started` and `run:finished` and is stored in history.
- A retry keeps the sequence's `trigger`. Its `scheduledFor` is the time the retry was due.
- The sequence ends with its last attempt. That attempt's outcome decides what follows:
  - children run as their `when` asks, or are skipped as `parent-failed`
    ([dependencies.md](dependencies.md));
  - `trigger()` resolves with that attempt's record;
  - the failure count for `pauseAfterFailures` goes up, or back to 0.

## Retries

```ts
retry: {
    attempts: 4,          // tries in total, including the first (1-100)
    delay: '10s',         // before the first retry (default '1s')
    backoff: 'exponential', // or 'fixed' (default 'exponential': 10s, 20s, 40s, …)
    maxDelay: '5m',       // cap (default '1h')
    jitter: true          // random wait between half and the full delay (default false)
}
```

**What gets retried:**

| Outcome | Retried? |
|---|---|
| `failure` (threw or returned an `Error`) | yes |
| `timeout` (`timeout` passed) | yes |
| `cancelled` (`cancel(runId)` or `stop()`) | no |
| any failure whose error has `retryable: false` | no |

**Errors that must not be retried:** throw or return `new TaskFailure(message, { retryable: false })`, or any error
whose own `retryable` property is exactly `false`. A 404 or a validation error won't get better by waiting.
- The run's `error` records `retryable: false`. Retry decisions read that record, never the live error, so it keeps
  working for executors that only pass serialised errors.
- `cause` isn't inspected: wrap the call inside the action if a library's error decides.
- A timeout is always retryable, and a cancelled run never is.

**When retries stop early:**
- **`pause()`** drops a pending retry. The sequence ends with the failed attempt: `trigger()` resolves with it, and the
  task's children neither run nor get a `parent-failed` skip. The sequence was given up, not finished.
- **`remove()`** and **`stop()`** do the same, and so does the runaway guard when it disables a task.
- **`pauseAfterFailures`** pausing the task drops its other pending retries the same way.

**Interaction with the schedule:**
- **`every`:** counts from the end of the *final* attempt.
- **Cron, window and one-off:** keep ticking. A tick that arrives while a retry is waiting finds the task busy, and `overlap` decides what happens.

## Overlap

A task is **busy** while any of these is true:
- an attempt is running;
- a retry is waiting;
- a run is waiting for a free slot (`maxConcurrent`).

What happens to a run that comes due while the task is busy depends on `overlap`:

| `overlap` | Behaviour |
|---|---|
| `'skip'` (default) | Dropped. `run:skipped` is emitted with `reason: 'overlap'`. `trigger()` resolves with `null`. |
| `'queue'` | Waits and starts as soon as the task is free, in order. At most 100 wait; later ones are skipped with `reason: 'queue-full'`. |
| `'allow'` | Starts alongside the run in progress. |

The rule applies the same way to schedule ticks, dependency runs and `trigger()`. Retries of a run in progress don't count
as new runs; they continue the sequence.

**Why cron schedules keep ticking:** cron, window and one-off schedules plan their next run as soon as the current
one comes due. So a run that takes 90 seconds on a minutely schedule doesn't push later runs off the minute;
the tick in between meets `overlap`. `every` schedules are different, because they mean "this long after the
previous run finished".

## Concurrency limit

`createScheduler({ maxConcurrent: 4 })` caps attempts in progress across all tasks.

- **Runs over the limit wait.** They are not skipped. Their task's status is `queued`, and they start first in, first out.
- **`pause()` and `remove()`** drop a task's waiting runs.
- **`stop()`** drops all waiting runs; their `trigger()` promises resolve with `null`.
- **A task waiting for a slot is busy.** A second run of the same task follows its `overlap` rule.

## Pausing after repeated failures

```ts
scheduler.add({ name: 'sync', schedule: { every: '1m' }, retry: { attempts: 3 }, pauseAfterFailures: 5, action: sync });
```

After 5 failed **sequences** in a row (each one after its retries), the task pauses itself, exactly as if `pause()` were
called: `task:paused` is emitted with `reason: 'failures'`, its status is `paused`, and its pending runs are dropped.

- **The option** is a whole number from 1 to 1000. Without it, a task never pauses itself.
- **What counts:** every completed sequence that ended other than `success`, whatever triggered it (schedule, startup,
  dependency or manual). A run ended by `cancel(runId)` counts. A success resets the count to 0.
- **What doesn't count:** sequences given up by `pause()`, `remove()`, `stop()` or the runaway guard, and anything that
  ends while the task is paused or removed or the scheduler is stopping. Those are control actions, not failures. A
  run still in progress under `overlap: 'allow'` that finishes after the pause neither resets nor raises the count.
- **The order** when a sequence ends: the count, children, the `trigger()` caller, then the pause. An `every` task that
  just paused itself doesn't announce a next run.
- **`resume()`** after a pause for `failures` starts the count again from 0. After a `pause()` by hand it keeps the
  count, so pausing and resuming doesn't wipe a streak.
- **`pause()` on a task that paused itself** does nothing and keeps the reason `failures`; `pauseGroup()` doesn't
  list it. While paused, a manual run that succeeds doesn't reset the count.

> **Across restarts:** with a state store (`FileStore`), the count and the pause are kept, and `start()` logs each
> restored pause as a `warn` with the way out. Without one they live in memory, and a restart starts the task unpaused
> with a count of 0. See [persistence.md](persistence.md).

## Fan-in

Several parents, `when` and `ctx.chain` are covered in [dependencies.md](dependencies.md).
