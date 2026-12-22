# Persistence: keeping task state across restarts

By default the scheduler keeps everything in memory, and a restart forgets it. A **state store** keeps each task's
state, so a restart, a deploy or a crash doesn't wipe it. Turning it on takes one line:

```ts
import { createScheduler, FileStore } from '@research-and-develop/task-scheduler';

const scheduler = createScheduler({ store: new FileStore({ dir: './data/scheduler' }) });
```

`FileStore` is built in and needs nothing but Node. For production, `SqliteStore` from
[`@research-and-develop/task-scheduler-store-sqlite`](https://github.com/research-and-develop/task-scheduler/tree/master/packages/store-sqlite)
keeps the same in one SQLite file. See [Choosing a store](#choosing-a-store).

## What is kept, and what isn't

| Kept | After a restart |
|---|---|
| Pauses, with their reason and time, including those made by `pauseAfterFailures` | Still paused. `start()` logs a `warn` for each, with the way out. |
| `runCount` and the failure streak | Counting continues, so `pauseAfterFailures` counts across restarts. |
| `lastRun`, `lastSuccess`, `lastFailure` | Shown in snapshots as before. |
| How often the schedule fired, and when it last came due | `times` keeps counting; a window runs once per window. These start over if the code changed the task's trigger. |
| Up to when every occurrence was dealt with, and a run a crash or `stop()` cut short | Missed runs are made up or reported (see below). |

**Not kept:** the task definitions themselves, `update()` changes, retries waiting for their delay, runs waiting in a
queue or for a `maxConcurrent` slot, and half-collected fan-in. These hold functions and live values that can't be
stored.

## Definition versus state

**Your code's definition wins at every start.** Only state is restored:
- An `update()` lasts until the process restarts. To keep a change, keep it in your own configuration and read it
  when you call `add()` (see [`update()`](runtime-control.md#updatename-patch-tasksnapshot)).
- A task whose **trigger** changed in the code (a different schedule, `every`, `after` or `when`) keeps its run count,
  streak, pause and last runs, but its schedule counts start over: `times` counts from 0 again. A change to `from`,
  `until` or `times` alone keeps them.
- A stored entry for a task your code no longer adds stays in the store, untouched, and `start()` lists it. If the
  task comes back later, it gets its state back.

## The lifecycle

**`start()`:**
1. Checks the task graph.
2. Claims the store. If another scheduler holds it, `start()` logs `waiting for the store: …` once and tries again
   every 10 seconds. After `claimTimeout` (default `'2m'`) it rejects with `STORE_LOCKED`, naming the holder. If it
   took the store over from a scheduler that never gave it back, it logs a `warn`:
   `took over <store> from <host>:<pid>:<id>, which never gave it back (it crashed or was killed)`.
3. Restores every task added so far. A task added later, even after `start()`, gets its state when it's added.
4. Logs `started with N task(s); restored M from <store> (last saved <time>, <n> ago)`, or
   `first start with <store>, nothing restored`.
5. Decides what each task missed (see below), then runs startup runs and plans every task. One line lists the missed
   runs.

**While running,** state is saved moments after it changes (a run finishing, a pause, an `update()`, a `remove()`),
in one `saveTasks` call holding only the tasks that changed. A save that fails is reported once as `scheduler:error`
and retried after 1 s, then 2 s, up to every 30 s, until it works again.

**`stop()`:** after the grace period and the last runs, waits for pending history writes, saves once more (up to 3
tries) and gives the lease back, so the next scheduler can start at once.

## Missed runs and catchUp

While the scheduler is down, runs come due and nobody runs them. A crash or a `stop()` can also cut a run short. At
`start()`, each task with restored state works out what it owes:
- **missed occurrences:** ones that came due after the last one it dealt with;
- **a run cut short:** a scheduled run that was in progress at a crash, cancelled at the end of `stop()`'s grace
  period, failed without a retry because the scheduler was stopping, or was still waiting for a retry or a slot.

What happens is the task's `catchUp` option:

```ts
scheduler.add({ name: 'report', schedule: { hours: 7 }, catchUp: 'once', catchUpWithin: '6h', action: sendReport });
```

| What the task owes | `catchUp: 'skip'` (default) | `catchUp: 'once'` |
|---|---|---|
| Nothing | Planned as usual. | Planned as usual. |
| Missed runs, or a run cut short | Reported: one `missed runs: …` line for the start, and `run:skipped` with reason `missed`. Planned from now. | **One** catch-up run (trigger `catch-up`) for all of it, due at the earliest owed time. Planned once it starts. |
| …but all of it older than `catchUpWithin` | (same as left) | Reported as `older than catchUpWithin`, as with `'skip'`. |
| …and the task has `runOnStart` | Not reported: the startup run happens anyway. | The catch-up run replaces the startup run. |

- **Windows** count as missed only once they have fully passed. The catch-up run is due at the window's last second,
  so the task still runs once per window. A window that is still open at start just runs in what is left of it.
- **`catchUpWithin`** looks at the most recent stretch: a `*/5` task down for 7 hours with `catchUpWithin: '6h'` makes
  up the first run of the last 6 hours. An occurrence exactly `catchUpWithin` ago counts.
- **`times`:** a catch-up run for a missed occurrence counts as one; skipped ones don't count. So `times: 3` after an
  outage still has its remaining runs. A run cut short was counted when it came due, and making it up doesn't count it
  again. `until` and `from` apply: an occurrence outside them isn't missed.
- **At most once.** If the catch-up run is cut short too (perhaps it is what crashes the process), the next start
  reports it (`its catch-up run was cut short too, so it isn't run again`) and doesn't run it. A run that crashes the
  process can't put the service in a restart loop.
- **Paused tasks** are left alone: time spent paused is never missed, and `resume()` plans from now.
- **Not made up:** runs of tasks with `after` (a parent's catch-up run triggers them again), runs a task's first start
  with a state store came too late for, and occurrences a late timer jumped over (a laptop asleep, a blocked event
  loop).
- The `missed runs` line is a `warn` if a cron, window or one-off task is listed, and `info` if only `every` tasks are.

### `every` keeps its countdown

`every` counts from the end of the previous run, and a restart doesn't start that over. After a restart, the countdown
continues from the end of the last run (or from a later `resume()`):
- **Time left:** the next run is when the countdown runs out, as if nothing had happened. An `every: '1d'` task
  restarted every 6 hours still runs daily.
- **Ran out while stopped:** that's a missed run, decided by `catchUp` as above. With `'skip'`, the countdown starts
  again from now; with `'once'`, the catch-up runs at once and the countdown starts from its end.
- **First start, or the code changed the period:** the countdown starts from now, as without a state store.
- `runOnStart` runs at once and counts from the end of that run, as always.
- Without a state store nothing can be found: `start()` warns about each task with `catchUp: 'once'`.

## One scheduler per store

Two schedulers running the same tasks would run each one twice. So a scheduler holds a **lease** on its store:
- It renews the lease every 10 seconds. A lease not renewed for 30 seconds is free to take, so after a crash the
  next scheduler starts within about 30 seconds.
- A stopping scheduler keeps renewing while its tasks finish, so a new instance in a rolling deploy waits for them.
- A scheduler that loses its lease **fences itself**: it reports `STORE_LOCKED`, cancels its running tasks at once,
  saves nothing more and stops. That happens when another scheduler took over, or when the store fails or hangs and no
  renewal worked for 20 seconds. A renewal that fails then is tried once more, a second later; one that takes longer
  than 5 seconds counts as failed. So it stops before the 30 seconds are over.

**After a sleep** (a laptop, a paused VM) or a long block of the event loop, the lease may have expired. The scheduler
renews it before it does anything else that came due:
- **Nobody took over:** it carries on, and runs in progress aren't touched. What came due meanwhile runs late, once.
- **Another scheduler took over:** it fences itself, and the runs that came due don't start. The other scheduler finds
  them missed.
- While a due run waits for that renewal, its `nextRunAt` is in the past. `pause()`, `update()`, `remove()` and `stop()`
  still cancel it. With `FileStore` and `SqliteStore` there is no wait: they answer at once.
- **Only runs started by a timer wait** (schedules and retries). `trigger()`, and tasks that run after another one, start
  at once, so right after waking they can start in the moment before the renewal: no time to speak of with `FileStore`
  and `SqliteStore`, up to about 5 seconds with an asynchronous store that hangs.

**Clock changes don't disturb it.** Renewals count elapsed time, so they keep their pace when the clock is set back or
forward, and the lease gets the new time at the next one. (A custom `Clock` needs to support the `elapsed` timer option
for that.) Clocks that differ between hosts shorten or lengthen the 30 seconds.

The renewal timer doesn't keep Node alive by itself.

## Choosing a store

| Store | Keeps | For |
|---|---|---|
| `MemoryStore` (the default) | History only, in memory | Anything that may forget its state at a restart |
| `createMemoryStateStore()` from `/testing` | State and history, in memory | Tests of restarts and recovery, with `simulateCrash` |
| `FileStore` (core) | State and history in a directory of a few files | A single small service; nothing extra to install |
| `SqliteStore` ([store-sqlite](https://github.com/research-and-develop/task-scheduler/tree/master/packages/store-sqlite)) | State and history in one SQLite file, its own or your application's (`shared: true`) | Production: checks the lease and writes in one transaction, readers never block it, indexed history |

Both `FileStore` and `SqliteStore` are safe for one scheduler, and both take `flush: false` for tests. Any `Store` of
your own with the four state methods below works too.

## FileStore

```ts
const store = new FileStore({ dir: './data/scheduler', historyLimit: 100 });
```

It keeps these files in `dir`, which is created if it's missing:

| File | Holds |
|---|---|
| `state.json` | Every task's state, with when and by whom it was saved. Indented, so you can read it. |
| `runs.jsonl` | Run history, one run per line, in the order recorded. |
| `lease.json` | Who holds the store: owner, host, process id. Its modification time is when the lease was last renewed. Deleted at a clean `stop()`. |
| `claim.lock` | There for the few milliseconds a scheduler takes to claim or release the store, so only one does at a time. One a crash left behind is replaced after 10 s. |

- **Writes are atomic.** `state.json` and `lease.json` are written to a temp file, flushed to disk and renamed over
  the old one, so a crash leaves the old file or the new one, never half of each. Temp files a crash left behind are
  deleted at the next start.
- **Every call is synchronous.** A save blocks the event loop for a few milliseconds; in exchange, writes happen in
  order and a fake-clock test needs no real waiting.
- **Renewing the lease (every 10 s) only sets `lease.json`'s modification time:** nothing is written or flushed, so
  nothing can be torn. Don't `touch` the file by hand; that renews the lease too.
- **A file it wrote itself isn't read again** until something else changes it (judged by its inode, size and
  modification time), so a save doesn't re-read `state.json`. An edit by hand, or another scheduler taking over, is
  noticed at the next call.
- **On Windows, another program can block a file** by having it open for a moment (antivirus, a backup, an indexer, an
  editor). The store tries again for about 0.3 s, blocking meanwhile, before the call fails with `INTERNAL`. A failed
  save or renewal is then tried again later, as after any other failure; a failed history record is lost.
- **`flush: false`** skips flushing writes to disk (fsync). Saves get several times faster. A crash of the process
  still loses nothing, but a power cut can lose the last saves or leave `state.json` unreadable (`STORE_INVALID`).
  Use it for tests and for data you can lose; keep the default in production.
- **History** keeps the last `historyLimit` runs per task (default 100) for `history()`. New runs are appended
  without a flush, so a power cut can lose the last few. When the file holds more than twice what is kept plus 1000
  lines, it is rewritten with only the runs kept; `next` cursors from before still work. A line cut short by a crash
  is dropped at the next start. About 0.5 KB per run: five tasks every 5 minutes with the default limit keep it under
  1.5 MB.
- **The files are internal** and may change between versions. One edit is promised to work: deleting a task's key to
  [reset it](#resetting-state).
- **`historyLimit` is applied as runs are recorded:** after lowering it, a task's older runs go once it runs again.
- **Keep the directory on a local disk.** On network file systems (NFS, SMB) the lease check, the atomic rename and the
  flush aren't reliable.
- **Permissions:** on Linux and macOS the directory is created for its owner only (`0700`) and the files are `0600`.
  Windows ignores these modes. The store refuses a `state.json` or `lease.json` that is a symbolic link.
- **Errors:** a file it can't read, or a `state.json` from a newer version, fails `start()` with `STORE_INVALID`,
  naming the file and the way out. A `lease.json` that isn't a lease can simply be deleted, with the scheduler
  stopped: it holds no task state. A file-system error (permissions, a full disk) is `INTERNAL`, with the path. A
  directory it can't write fails `start()` at once, not the first save.
- **One holder.** Schedulers starting at the same moment take turns through `claim.lock`, and one of them gets the
  store. Every save, renewal and history record checks `lease.json` first. Each claim also raises an epoch, and a save
  won't replace a `state.json` written under a newer one, so a scheduler that lost the store can't overwrite its
  successor's state.
- **What files can't rule out:** a process that freezes for over 10 s (a paused VM) in the instant between its last check
  and its write. Another scheduler may take over meanwhile, and the late write can land on top. If that write was a
  claim, two schedulers may hold the store until the next renewal, at most 10 s later. `SqliteStore` checks and writes
  in one transaction, so it has no such moment: prefer it when that matters.
- `history()` from a second `FileStore` on the same directory (a script reading what the service recorded) sees new
  runs as they're appended. Only one of them may run a scheduler.

## Guarantees

- **No exactly-once.** State is saved moments after a change, not before an action starts. A run in progress is
  remembered, so a crash mid-run is made up (`catchUp: 'once'`) or reported. It can then run twice, if the crash came
  after its effect but before its end was saved. A crash can also lose the last changes. Make actions that matter
  idempotent.
- **History and state are separate writes.** After a crash between them, history can lack a run that `runCount`
  counts.

## When start() fails

- **`STORE_LOCKED`:** another scheduler still held the store after `claimTimeout`. Check that only one instance runs
  (in Docker, `replicas: 1` and stop-first deploys), or raise `claimTimeout` above your `gracePeriod`.
- **`STORE_INVALID`** from the store: its data can't be read. `start()` refuses rather than start empty, which would
  silently resume paused tasks. Fix or move the data aside, then start again.

`start()` can be called again after it rejects. If the service exits instead, each restart by its orchestrator logs
the same clear error, and no task runs with wrong state in the meantime.

One task's entry that can't be read only resets that task, with a `STORE_INVALID` `scheduler:error`; its entry is
replaced at the next save. If only some of its fields can't be read, the rest is used and the error says what became
of each: an unreadable pause keeps the task paused, an unreadable time starts its schedule counts over, and an
unreadable `lastRun`, `lastSuccess` or `lastFailure` is left out until the next one.

### Upgrades, downgrades and rolling deploys

Two versions of the scheduler may take turns on one store:
- **Fields an older version doesn't know are kept** and written back with its saves. They are dropped only when the
  task's trigger changes, since they may describe the old schedule.
- **An entry in a format only a newer version can read is left untouched.** The task runs with fresh state in the older
  one, which reports it. When the newer version is back, it continues from that entry, which knows nothing of the runs
  in between.
- **An old version waits for a new one's lease** as for any other, and the other way round.
- **History recorded in a newer format** isn't listed by an older version, but isn't lost either.
- **A whole store in a newer format** (`state.json`, or the SQLite schema) fails `start()` with `STORE_INVALID` rather
  than being overwritten.

## Operating

### In Docker

Keep the store's directory on a volume, or every new container starts fresh:

```yaml
services:
  worker:
    image: my-worker
    volumes:
      - scheduler-data:/app/data/scheduler   # new FileStore({ dir: '/app/data/scheduler' })
    stop_grace_period: 45s                   # longer than gracePeriod; see below
volumes:
  scheduler-data:
```

- An image that runs as a non-root user needs the directory to be theirs: `RUN mkdir -p /app/data/scheduler && chown
  node:node /app/data/scheduler` before `USER node`. A bind mount needs the same on the host. `start()` failing with
  `EACCES` means this. A volume that already exists keeps its owner: `chown` it once, from a container run as root.
- Add the directory to `.gitignore` and `.dockerignore`, so local state never ends up in a commit or an image.
- Run one replica per store, and deploy stop-first. A second container waits in `start()` while the first holds the
  store, up to `claimTimeout`.

### Stopping in time

`stop()` waits up to `gracePeriod` (default 30 s) for running tasks, then saves and gives the store back. Whatever
stops the process must wait longer than that, or the final save is cut off. State is also saved as it changes, so
that loses at most the last few moments, but runs in progress are cut short (and made up or reported at the next
start).

- **Docker** sends `SIGTERM`, then `SIGKILL` after 10 s by default. Raise `stop_grace_period` (Compose) or `docker
  stop -t`, or lower `gracePeriod`.
- **`pm2-runtime`** kills the app 1.6 s after the stop signal by default (`kill_timeout`). Its auto-exit check can also
  end the container a few seconds into a stop, whatever `kill_timeout` says: a stopping app doesn't count as online.
  Run it with `--no-auto-exit` and a `kill_timeout` above `gracePeriod`, or run `node` directly (with `init: true` in
  Compose, or `docker run --init`, so signals reach it).
- **systemd** waits `TimeoutStopSec` (90 s by default).

Handle both signals, and exit once `stop()` is done:

```ts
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

- `SIGINT` is Ctrl+C, and the only one of the two that Windows sends. Docker, systemd and Kubernetes send `SIGTERM`.
- `process.on`, not `once`: with `once`, a second Ctrl+C would kill the process in the middle of the final save. `stop()`
  called again returns the promise of the first call.
- **Always call `stop()`, also in a script that just ends.** Without it the lease stays, and the next start waits up to
  30 seconds for it to expire.

**`stop()` always ends, also with a store that fails or hangs.** The final save is tried three times. One that doesn't
answer gets the rest of the grace period (at least 5 seconds, at most 30). What couldn't be saved is reported as a
`scheduler:error`, with since when changes are lost.

### Resetting state

With the scheduler stopped:
- **One task:** delete its key under `"tasks"` in `state.json`. It starts fresh at the next start, as a new task. (With
  `SqliteStore`: `DELETE FROM task_scheduler_tasks WHERE name = '…'`.)
- **Everything:** delete the directory (or move it aside, to keep it).

To resume paused tasks at start without touching the files, read the names from your own configuration:

```ts
await scheduler.start();
for (const name of (process.env.RESUME_TASKS ?? '').split(',').filter(Boolean)) scheduler.resume(name);
```

### Your own run ids

If you pass `createId`, its ids must stay unique across restarts (not a counter that starts at 1 again): run history
outlives the process, and ids are how you tell its runs apart. The default is a random UUID.

### Backups and moving

- `state.json` is always replaced in one step, so copying the directory while the scheduler runs gives a consistent
  `state.json` (and a `runs.jsonl` that may lack the last few runs).
- **Restoring a backup acts like an outage since it was saved:** counts go back to what they were, and runs since then
  count as missed, decided by each task's `catchUp`.
- **Moving the directory to another host works.** If the old host didn't stop cleanly, the new one waits until the old
  lease expires (30 s by the new host's clock) and logs that it took over.

## Writing a state store

A state store is a `Store` with all four of these methods (a store with only some of them is rejected):

```ts
interface Store {
    recordRun(run: RunRecord): void | Promise<void>;
    listRuns(query: StoreQuery): StorePage | Promise<StorePage>;
    claim?(request: LeaseRequest): StoreClaim | Promise<StoreClaim>;
    renew?(request: LeaseRequest): void | Promise<void>;
    saveTasks?(request: LeaseRequest, put: readonly StoredTask[], remove: readonly string[]): void | Promise<void>;
    release?(owner: string): void | Promise<void>;
}
```

The rules, decided on `request.now` (the scheduler's clock; a store never reads the time itself):
- A lease is **live** while `now - renewedAt < expiresAfterMs`. One renewed further in the future than
  `expiresAfterMs` (a clock set back) counts as expired. Store the holder's `expiresAfterMs` with the lease and use
  the longer of that and the request's, so versions with different timings agree on when a lease ends.
- `claim` takes a missing, expired or own lease and returns the saved tasks. A live lease of another owner throws a
  `TaskSchedulerError` with code `STORE_LOCKED` that names the holder.
- `renew` and `saveTasks` work for the holder, even after its lease expired, as long as nobody took it. Otherwise
  they throw `STORE_LOCKED`.
- `recordRun` may refuse records after the scheduler lost or released the lease, but only with `STORE_LOCKED`. The
  scheduler then stops, as after a refused save. A store whose records can't collide may keep accepting them.
- `saveTasks` is atomic: after a crash, all of it is there or none of it. A name in both `put` and `remove` is kept.
- `release` by another owner does nothing. The store can be claimed again at once.
- `claim` may return `tookOverFrom` (`{ owner, renewedAt }`) when it took an expired lease that was never given back;
  the scheduler logs it.
- A stored task's `state` is JSON the scheduler writes and reads. Store it as is, with every field: its format is
  internal and versioned by the scheduler.
- Run records only ever gain optional fields, and `outcome` may gain values, so store the record whole. A very long
  `error.message` or `error.stack` is already cut (to 2,048 and 8,192 characters). When reading, skip a stored
  record that is damaged rather than fail the page.

`storeContract` from `/testing` checks all of this:

```ts
import { describe, it } from 'vitest';
import { storeContract } from '@research-and-develop/task-scheduler/testing';

storeContract({ describe, it }, () => new MyStore());
```

## Testing recovery

```ts
import { createFakeClock, createMemoryStateStore, simulateCrash } from '@research-and-develop/task-scheduler/testing';

const clock = createFakeClock(new Date(2026, 0, 5, 8, 0));
const store = createMemoryStateStore();
const first = createScheduler({ clock, store }).add(task);
await first.start();
await clock.advance('1h');
await simulateCrash(first);   // as if the process was killed: nothing saved, no lease given back
await clock.advance('30s');   // the lease expires

const second = createScheduler({ clock, store }).add(task);
await second.start();         // restores what the first one saved
```

To test a sleep or a clock change, `clock.jump('2m')` lets time pass with nothing firing on the way (then fires what
came due, late), and `clock.setTime(date)` sets the wall clock either way without any time passing.

A `FileStore` works with the fake clock too, with real files. Each simulated run is real disk writes, so for tests
that cover days of frequent runs, pass `flush: false` (several times faster), or use `createMemoryStateStore()`
(no disk at all).
