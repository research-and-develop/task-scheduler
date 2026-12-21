# Persistence: keeping task state across restarts

By default the scheduler keeps everything in memory, and a restart forgets it. A **state store** keeps each task's
state, so a restart, a deploy or a crash doesn't wipe it.

> A file store built into the package and a SQLite store are coming. Until then, use a `Store` of your own with the
> four state methods below, or `createMemoryStateStore()` from `/testing` in tests.

## What is kept, and what isn't

| Kept | After a restart |
|---|---|
| Pauses, with their reason and time, including those made by `pauseAfterFailures` | Still paused. `start()` logs a `warn` for each, with the way out. |
| `runCount` and the failure streak | Counting continues, so `pauseAfterFailures` counts across restarts. |
| `lastRun`, `lastSuccess`, `lastFailure` | Shown in snapshots as before. |
| How often the schedule fired, and when it last came due | `times` keeps counting; a window runs once per window. These start over if the code changed the task's trigger. |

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
   every 10 seconds. After `claimTimeout` (default `'2m'`) it rejects with `STORE_LOCKED`, naming the holder.
3. Restores every task added so far. A task added later, even after `start()`, gets its state when it's added.
4. Logs `started with N task(s); restored M from <store> (last saved <time>, <n> ago)`, or
   `first start with <store>, nothing restored`.

**While running,** state is saved moments after it changes (a run finishing, a pause, an `update()`, a `remove()`),
in one `saveTasks` call holding only the tasks that changed. A save that fails is reported once as `scheduler:error`
and retried after 1 s, then 2 s, up to every 30 s, until it works again.

**`stop()`:** after the grace period and the last runs, waits for pending history writes, saves once more (up to 3
tries) and gives the lease back, so the next scheduler can start at once.

## One scheduler per store

Two schedulers running the same tasks would run each one twice. So a scheduler holds a **lease** on its store:
- It renews the lease every 10 seconds. A lease not renewed for 30 seconds is free to take, so after a crash the
  next scheduler starts within about 30 seconds.
- A stopping scheduler keeps renewing while its tasks finish, so a new instance in a rolling deploy waits for them.
- A scheduler that loses its lease (another one took over, or no renewal worked for 20 seconds) **fences itself**: it
  reports `STORE_LOCKED`, cancels its running tasks at once, saves nothing more and stops.

The renewal timer doesn't keep Node alive by itself. Clocks that differ between hosts shorten or lengthen the 30
seconds.

## Guarantees

- **No exactly-once.** State is saved moments after a change, not before an action starts. A crash can lose the last
  changes, so a run can be repeated. Make actions that matter idempotent.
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
replaced at the next save. An entry written by a newer version of the scheduler is left untouched, and the task runs
with fresh state in this process.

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
  `expiresAfterMs` (a clock set back) counts as expired.
- `claim` takes a missing, expired or own lease and returns the saved tasks. A live lease of another owner throws a
  `TaskSchedulerError` with code `STORE_LOCKED` that names the holder.
- `renew` and `saveTasks` work for the holder, even after its lease expired, as long as nobody took it. Otherwise
  they throw `STORE_LOCKED`.
- `saveTasks` is atomic: after a crash, all of it is there or none of it. A name in both `put` and `remove` is kept.
- `release` by another owner does nothing. The store can be claimed again at once.
- A stored task's `state` is JSON the scheduler writes and reads. Store it as is.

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
