# Retries, overlap and concurrency

## Run sequences and attempts

A **run sequence** starts when a task is due: by its schedule, at startup, after its parents, or through `trigger()`.
It is made of one or more **attempts**.

- Each attempt is its own `RunRecord`, with `attempt: 1, 2, …`.
- Each attempt emits `run:started` and `run:finished` and is stored in history.
- A retry keeps the sequence's `trigger`. Its `scheduledFor` is the time the retry was due.
- The sequence ends with its last attempt. That attempt's outcome decides what follows:
  - children run, or are skipped as `parent-failed`;
  - `trigger()` resolves with that attempt's record.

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

**When retries stop early:**
- **`pause()`** drops a pending retry. The sequence ends with the failed attempt: `trigger()` resolves with it, and the
  task's children neither run nor get a `parent-failed` skip. The sequence was given up, not finished.
- **`remove()`** and **`stop()`** do the same, and so does the runaway guard when it disables a task.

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

## Fan-in

`after: ['rates', 'prices']` runs the task once **each** parent has succeeded since the task last ran.

- **`ctx.input`** is `{ rates: …, prices: … }`. It always follows the shape of `after`, so `after: ['rates']` also gives a record.
- **A parent runs several times before the others:** the latest success counts.
- **A parent's run doesn't succeed:** that parent's pending success is dropped, and `run:skipped` (`parent-failed`) is emitted.
- **`ctx.chain`** lists the direct parents in `after` order, then their ancestors, each run once. In a diamond, the shared root appears once.
