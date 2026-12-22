# @research-and-develop/task-scheduler

A zero-dependency task scheduler for Node.js, written in TypeScript.

- **Schedules:** fixed intervals, cron-like wall-clock times, a random time inside a daily window (to look human), and one-off times.
- **Task chains:** a task can run `after` another one and receives that task's result.
- **Safe by construction:** schedules are validated when you add a task, every search for the next run is bounded, timers handle any delay, and a failing task never takes the scheduler down.
- **Observable:** typed events for every run, structured logging, and run history.
- **Testable:** a fake clock lets you test your schedules in milliseconds.

Requires Node.js 24 or newer. ESM, and also `require()`-able from CommonJS.

```sh
npm install @research-and-develop/task-scheduler
```

## Quick start

```ts
import { createScheduler } from '@research-and-develop/task-scheduler';

const scheduler = createScheduler()
    .add({
        name: 'fetch-rates',
        schedule: { every: '5m' },
        runOnStart: true,
        timeout: '30s',
        action: async ctx => fetchRates({ signal: ctx.signal })
    })
    .add({
        name: 'save-rates',
        after: 'fetch-rates',
        action: ctx => saveRates(ctx.input) // the result of fetch-rates
    });

scheduler.on('run:finished', run => {
    if (run.outcome !== 'success') notifyOps(`${run.task} ${run.outcome}: ${run.error?.message}`);
});

await scheduler.start();
// stop() waits for running tasks (and, with a state store, saves and gives the store back).
// Then exit: open handles such as DB pools or sockets keep Node running. SIGINT is Ctrl+C, SIGTERM what Docker
// and systemd send. Signals after the first change nothing: stop() is already on its way.
for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        scheduler.stop().then(
            () => process.exit(0),
            error => {
                console.error(error);
                process.exit(1);
            }
        );
    });
}
```

## Schedules

| Schedule | Runs |
|---|---|
| `{ every: '5m' }` | 5 minutes after the previous run *finished*. Accepts ms (`300000`, `'300000'`) or units: `ms`, `s`, `m`, `h`, `d`, `w`, combined like `'1h30m'`. The first run is one interval after `start()`. |
| `{ hours: 9 }` | Daily at 09:00:00. |
| `{ hours: '9,17', days: 'weekdays' }` | At 09:00 and 17:00, Monday to Friday. |
| `{ minutes: '*/15' }` | Every quarter hour, at second 0. |
| `{ days: 'Sun', hours: 23, minutes: 59, seconds: 59 }` | Once a week. |
| `{ daysOfMonth: 1, hours: 6 }` | 06:00 on the 1st of every month. |
| `{ daysOfMonth: '1-7', days: 'Mon', hours: 9 }` | 09:00 on the first Monday of every month (all fields must match). |
| `{ daysOfMonth: 'L', hours: 18 }` | 18:00 on the last day of every month. `'L-2'` is two days before it; `-1` works too. |
| `{ days: 'Fri', nth: 'last', hours: 17 }` | 17:00 on the last Friday of every month. `nth` takes 1-5, `'last'` or a list, with one weekday in `days`. |
| `{ months: 'Jan,Jul' }` | Midnight on January 1st and July 1st. |
| `{ cron: '0 9 * * Mon-Fri' }` | A cron expression: 5 fields, or 6 with seconds first. Macros like `@daily`, `L` in day-of-month and `FRI#3`/`FRI#L` work too. |
| `{ between: '09:00-11:30', days: 'Mon,Wed,Fri' }` | Once per allowed day, at a random second inside the window (both ends inclusive). A window may cross midnight: `'22:00-02:00'` with `days: 'Fri'` is Friday night. |
| `{ at: '2026-12-31T23:00:00Z' }` | Once. Also takes a `Date` or epoch ms. A time already in the past never runs. |
| `{ every: '1h', from: '2026-12-01T09:00', until: '2026-12-24' }` | Hourly within those dates. `from`, `until` and `times: n` work on every form except `at`. A date-only `until` means the end of that local day. `times` counts on across restarts with a state store, and per process without one. |

**Cron-like fields** (`seconds`, `minutes`, `hours`, `daysOfMonth` 1-31, `months` 1-12) take a number, an array of numbers, or a string. A string can use `*`, lists (`0,30`), ranges (`9-17`) and steps (`*/15`, `10-50/10`). `months` also takes names (`'Jan-Mar'`, `'july'`).

**Default rule for missing fields:**
- Fields *finer* than the finest one you give default to their minimum, so `{ hours: 9 }` is 09:00:00, not "every second during 9 o'clock", and `{ months: 'Jan' }` is January 1st at midnight.
- Fields *coarser* than the finest one you give default to every value.
- **Every field must match**, both day fields included. Classic cron runs when *either* day field matches, so a cron string that restricts both is rejected; write it in the object form.
- A date that never exists (`{ daysOfMonth: 31, months: 'Feb' }`), or that can go more than 5 years without a run (February 29 on a Monday), is rejected when the task is added.

**`days`** takes:
- comma-separated full names (`Monday`), 3-letter names (`Mon`) or 2-letter names (`Mo`), in any case;
- ranges (`Mon-Fri`, `Fri-Mon`);
- numbers 0-7 (0 and 7 are Sunday), `'*'`, `'weekdays'`, `'weekends'`;
- an array of any of the above.

Invalid values throw a `ScheduleError` from `add()`, with a `path` such as `schedule.hours`.

**Previewing a schedule:**

```ts
import { describeSchedule, nextRun, nextRuns } from '@research-and-develop/task-scheduler';
nextRun({ hours: 9, days: 'weekdays' });          // → Date of the next weekday 09:00
nextRuns({ cron: '0 9 1 * *' }, 3);               // → the next three 1st-of-the-month 09:00s
describeSchedule({ minutes: '*/15', hours: '9-17' }); // → 'every 15 minutes, between 09:00 and 17:59'
```

More in [docs/core/schedules.md](https://github.com/research-and-develop/task-scheduler/blob/master/docs/core/schedules.md).

### Time zones and daylight saving

Schedules use the process's local time (`TZ`):
- **Time skipped by a spring-forward change:** a wall-clock time that doesn't exist that day (02:30 when clocks jump from 02:00 to 03:00) runs once, at the shifted instant (03:30).
- **Time repeated by a fall-back change:** a wall-clock time that happens twice runs once, at its first occurrence.
- **Intervals:** `every` measures elapsed time and ignores DST.

## Tasks

```ts
scheduler.add({
    name: 'report',          // unique, 1-80 chars of letters, digits, _ . : -
    schedule: { hours: 7 },  // or `after: 'other'` / `after: ['a', 'b']`; one of the two is required
    runOnStart: true,        // also run once when the scheduler starts (schedule tasks only)
    args: { to: 'ops' },     // → ctx.args
    group: 'reports',        // free-form label; pauseGroup()/resumeGroup() use it
    timeout: '2m',           // fail as 'timeout' and abort ctx.signal after this long
    retry: { attempts: 3, delay: '30s' }, // try again after a failure or timeout
    overlap: 'skip',         // when due while still busy: 'skip' (default), 'queue' or 'allow'
    pauseAfterFailures: 5,   // pause itself after 5 failed runs in a row (task:paused, reason 'failures')
    catchUp: 'once',         // with a state store: make up runs missed while stopped (schedule tasks only)
    catchUpWithin: '6h',     // ...but only those missed in the last 6 hours
    action: async ctx => { /* ... */ }
});
```

**The action receives `ctx`:**
- `ctx.args`: the task's `args`.
- `ctx.input`: the parent's result, for tasks with `after`. With `after: ['a', 'b']`, a record `{ a, b }` of their results.
- `ctx.signal`: an `AbortSignal`, aborted on timeout or stop. Pass it to `fetch`, timers and similar.
- `ctx.run`: `{ id, trigger, attempt, scheduledFor, startedAt }`. `trigger` is `'schedule'`, `'startup'`, `'dependency'`, `'manual'` or `'catch-up'`; `attempt` counts retries from 1.
- `ctx.chain`: the parent runs that led here, nearest first, each with its `outcome`, `result` and `error`.
- `ctx.log(message | { level, message, meta })`: structured logging, awaited by the logger.

**How a run ends:**
- Returning a value means success.
- Throwing, or returning an `Error`, means failure. The run's `exitCode` comes from the error's `exitCode` if it has one, otherwise 1. `TaskFailure` lets you set it explicitly.
- With `retry`, a failure or timeout is tried again after `delay`, doubling each time (`backoff: 'fixed'` keeps it the same) up to `maxDelay` (default `'1h'`), for at most `attempts` tries in total. Each attempt is its own run record. Cancelled runs are not retried, and neither are errors with `retryable: false` (`new TaskFailure('404', { retryable: false })`).
- Children run after the final attempt: by default only if it succeeded.

**Typed tasks:** `const load = defineTask({ name: 'load', … })` returns the definition as a typed `TaskRef`. A task with `after: load` gets `ctx.input` typed as `load`'s result, and `trigger(save, { input })` is checked. Every method that takes a task name also takes a ref.

**Dependencies:** `after: 'a'` runs each time `a` succeeds. `when: 'failed'` runs it each time `a` fails instead (a failure handler; use `overlap: 'queue'`), and `when: 'finished'` either way. With `after: ['a', 'b']`, the task runs once every parent has succeeded (or finished) since its last run; `when: 'failed'` doesn't wait for the others. More in [docs/core/dependencies.md](https://github.com/research-and-develop/task-scheduler/blob/master/docs/core/dependencies.md).

**Overlapping runs:** a run that comes due while the task is still busy (running, waiting to retry, or waiting for a slot) follows `overlap`:
- `skip` (default) drops it and emits `run:skipped`.
- `queue` runs it afterwards (up to 100 waiting).
- `allow` runs it alongside.

Cron, window and one-off schedules keep ticking on time while a run is in progress. `every` counts from the end of the previous run.

More in [docs/core/retries-and-overlap.md](https://github.com/research-and-develop/task-scheduler/blob/master/docs/core/retries-and-overlap.md).

## Scheduler

```ts
const scheduler = createScheduler({
    logger,             // default consoleLogger() (info and above); silentLogger to mute
    store,              // run history; default in-memory. new FileStore({ dir }) also keeps task state across restarts
    gracePeriod: '30s', // how long stop() waits for running tasks before cancelling them
    claimTimeout: '2m', // with a state store: how long start() waits while another scheduler holds it
    maxConcurrent: 4,   // at most this many runs at once across all tasks; the rest wait (default: no limit)
    clock, random, createId // injectable for tests
});
```

**Methods:**
- `add(task)`: chainable. Throws on invalid input or a duplicate name.
- `start()`: checks that every `after` names an existing task and that there are no loops, then starts. With a state store, it first claims the store and restores each task's state.
- `stop({ gracePeriod })`: stops planning, waits for running tasks, then cancels the rest (`outcome: 'cancelled'`). Also available as `await using scheduler = ...`.
- `get(name)` and `list()`: snapshots with `status` (`idle`, `queued`, `running`, `retrying`, `paused`, `done`, `disabled`), the task's settings, `runCount`, `consecutiveFailures`, `pause`, `nextRunAt`, `lastRun`, `lastSuccess` and `lastFailure`. `describeTrigger(snapshot.trigger)` gives "every 5 minutes" or "after load (when it failed)".
- `history({ task, outcome, trigger, since, before, limit, cursor })`: one page `{ runs, next? }` of finished runs, newest first. Pass `next` as `cursor` for the page after. More in [docs/core/runtime-control.md](https://github.com/research-and-develop/task-scheduler/blob/master/docs/core/runtime-control.md#history).
- `on(event, listener)`: returns an unsubscribe function.

**Runtime control** ([docs/core/runtime-control.md](https://github.com/research-and-develop/task-scheduler/blob/master/docs/core/runtime-control.md)):
- `trigger(name, { args?, input? })`: run now, optionally with this run's `ctx.args` or `ctx.input`. Resolves with the final record, or `null` if skipped.
- `settled({ signal? })`: resolves once nothing is running, queued or waiting to retry. Handy in scripts and tests.
- `pause(name)` / `resume(name)`, and `pauseGroup(group)` / `resumeGroup(group)`: stop and restart automatic runs. Missed runs are not made up.
- `update(name, patch)`: change a task in place (`{ schedule: { every: '5m' }, retry: null }`); `null` clears a key. Re-plans only when the trigger changes. A change lasts until restart: at every start, your code's definition applies again. To keep a change, store it in your own config and read it when you call `add()`.
- `remove(name)`: refused while other tasks run after it.
- `cancel(runId)`: abort a run in progress.

**Events:**
- `scheduler:started`, `scheduler:stopping`, `scheduler:stopped`
- `scheduler:error`: problems outside a run, such as a logger, store or listener that failed.
- `task:added`, `task:updated`, `task:scheduled`, `task:paused` (`{ task, reason }`: `'user'` or `'failures'`), `task:resumed`, `task:removed`
- `run:started`, `run:finished`, `run:retrying`, `run:skipped` (with a `reason`), `run:log`

Run records are JSON-safe.

**Logging** goes through one `Logger` per scheduler: `{ log(entry) }`. An entry has `time`, `level`, `message`, and optionally `task`, `runId` and `meta`. Route on `meta` to send some entries elsewhere:

```ts
const logger = {
    async log(entry) {
        console.log(entry.level, entry.task ?? '', entry.message);
        if (entry.meta?.type === 'telegram') await sendTelegram(entry.message);
    }
};
// inside an action:
await ctx.log({ level: 'warn', message: 'rate limit hit', meta: { type: 'telegram' } });
```

**The scheduler logs its own work** through the same logger, so you don't need event listeners just to log:
- `error`: every run that fails, times out or is cancelled, as `run <id> ended with <outcome>: <message>`, with the
  run's error (`name`, `message`, `code`, `stack`) in `meta.error`. Also everything reported as `scheduler:error`: its
  error in `meta.error` and, when it wraps another one (`the store failed to record a run: disk full`), that one in
  `meta.cause`.
- `warn`: a run skipped because the task was busy (`overlap`) or its queue was full; a task paused by
  `pauseAfterFailures`; running tasks cancelled when `stop()`'s grace period ends; with a state store, each restored
  pause, stored times later than now, and runs missed while stopped (`info` if only `every` tasks missed any).
- `info`: `started with N task(s)` (with a state store, what was restored and when it was saved); waiting for the store
  or for running tasks; a task paused, resumed, updated, removed, or with no more runs scheduled.
- `debug`: each run's start and success, each task's next run time, and other skipped runs.

`consoleLogger()` shows `info` and above (`consoleLogger({ minLevel: 'debug' })` for everything) and prints the stacks
of `meta.error` and `meta.cause` below their entry.

A logger therefore sees every problem, so listeners on `run:finished` or `scheduler:error` that only log would log
each one twice. One case never reaches the logger: when the logger itself fails, the scheduler emits
`scheduler:error` without logging it. Keep a `scheduler:error` listener if you need to see that.

## Keeping state across restarts

A **state store** keeps each task's state, not just its run history: pauses (including `pauseAfterFailures`), run
counts and `times`, failure streaks, and the last runs. After a restart or a deploy, tasks carry on where they were.

- **The code's definition wins.** The schedule, options and `update()` changes come from your code at every start.
  Only state is restored. A task whose trigger changed in the code starts its schedule counts over.
- **One scheduler per store.** The scheduler holds a lease on the store, renewed every 10 s. A second one waits in
  `start()` (up to `claimTimeout`) until the first stops, or until 30 s after it crashed.
- **Saved as it changes,** moments after each change, and once more at `stop()`.
- **Missed runs are found.** Runs that came due while the scheduler was down, and a run a crash or `stop()` cut short,
  are reported at start (`run:skipped`, reason `missed`). With `catchUp: 'once'`, one run (trigger `catch-up`) makes
  them up; `catchUpWithin: '6h'` limits that to recent ones. A catch-up run that is cut short too isn't tried again.
- **`every` keeps its countdown,** so a daily task restarted every few hours still runs daily.

`FileStore` is built in and keeps it all in a directory, with nothing but Node:

```ts
import { createScheduler, FileStore } from '@research-and-develop/task-scheduler';

const scheduler = createScheduler({ store: new FileStore({ dir: './data/scheduler' }) });
```

It writes `state.json` atomically, appends history to `runs.jsonl` (the last `historyLimit` runs per task, default
100) and keeps its lease in `lease.json`. For production, `SqliteStore` from
[`@research-and-develop/task-scheduler-store-sqlite`](https://www.npmjs.com/package/@research-and-develop/task-scheduler-store-sqlite)
keeps the same in one SQLite file. Any `Store` with `claim`, `renew`, `saveTasks` and `release` is a state store too.
More in
[docs/core/persistence.md](https://github.com/research-and-develop/task-scheduler/blob/master/docs/core/persistence.md).

## Testing your schedules

```ts
import { createFakeClock, seededRandom } from '@research-and-develop/task-scheduler/testing';

const clock = createFakeClock(new Date(2026, 0, 5, 8, 0));
const scheduler = createScheduler({ clock, random: seededRandom(1) }).add(task);
await scheduler.start();
await clock.advance('1d'); // fires every due timer in order; no real waiting
```

`clock.jump('5m')` lets time pass with nothing firing on the way, then fires what came due, late: a laptop that slept.
`clock.setTime(date)` sets the wall clock either way, as an NTP correction does.

Writing your own `Store`? `/testing` also exports `storeContract`, the tests every store must pass. It works with any
runner that has `describe` and `it` (Vitest, Jest, `node:test`):

```ts
import { describe, it } from 'vitest';
import { storeContract } from '@research-and-develop/task-scheduler/testing';

storeContract({ describe, it }, () => new MyStore());
```

To test recovery, `createMemoryStateStore()` is a state store in memory, and `simulateCrash(scheduler)` stops a
scheduler the way a killed process does: nothing saved, no lease given back.

## TypeScript

Types are included. Your project needs `@types/node`, since the public types use Node's `AbortSignal` and `AsyncDisposable`.

## Migrating from the previous scheduler

| Before | Now |
|---|---|
| `TaskScheduler.getInstance(opts).add(...)` | `createScheduler(opts).add(...)`, then `await scheduler.start()` |
| `runAt: { interval: ms }` | `schedule: { every: ms }` |
| `runAt: { days, hours, minutes, seconds }` | `schedule: { days, hours, minutes, seconds }`. Missing finer fields now default to 0. |
| `runAt: { timeBetween: '09:00-11:00', days }` | `schedule: { between: '09:00-11:00', days }` |
| `immediate: true` | `runOnStart: true` |
| `dependsOn: 'parent'` | `after: 'parent'`. It can't be combined with `schedule` or `runOnStart`. |
| `actionArgs` | `args` |
| `action(actionArgs, dependArgs, schedulerArgs)` | `action(ctx)`: `ctx.args`, `ctx.input`, `ctx.chain`, `ctx.log` |
| `schedulerArgs.executionChain` | `ctx.chain` (nearest parent first, with `result`) |
| `onError(taskOrError)` | `on('run:finished', run => run.outcome !== 'success' && ...)` and `on('scheduler:error', ...)` |
| `onLog({ type: 'telegram', ... })` | A `logger` that routes on `entry.meta.type`, with `ctx.log({ ..., meta: { type: 'telegram' } })` |
| Single-letter days (`M`, `T`, `R`, ...) | Use 2- or 3-letter names (`Mo`, `Tue`, ...). Single letters were ambiguous. |
| An empty field (`seconds: ''`) meant `*` | Leave the field out, or write `'*'`. An empty string now throws, so turn unset environment variables into `undefined`: `seconds: process.env.SECONDS \|\| undefined`. |

`add()` names the replacement if you pass an old option such as `runAt`, `immediate` or `dependsOn`.

**Behaviour that changed:**
- Invalid schedules and tasks throw from `add()` instead of failing later. That includes an empty string in a schedule
  field.
- Returned and thrown errors both count as failures.
- A run-on-start task that throws is no longer retried in a loop.
- Delays over 24.8 days work.
- Schedulers are independent instances: there's no singleton and no global logger.
