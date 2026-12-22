---
type: plan
title: Persistence hardening before the first release
status: done
created: 2026-12-21
updated: 2026-12-22
scope: packages/core, packages/store-sqlite
related: [../../audits/202612/audit_20261221_persistence-pre-release.md, plan_20261204_phase-3-persistence.md, ../../core/persistence.md]
---

# Persistence hardening before the first release

Fixes every finding of the [pre-release persistence audit](../../audits/202612/audit_20261221_persistence-pre-release.md)
before core 0.2.0 and store-sqlite 0.1.0 are first published. Afterwards, what users store on disk can evolve without
losing their data. "One scheduler per store" then holds in every case the audit found, except one documented, narrow
`FileStore` window.

## Why

The audit found five High findings and eight Medium ones. Two kinds of them matter before publishing:

- **Stored formats** (H4, H5, M4, M5, M6). Once users have data on disk, every format is a promise. Today:
  - the trigger key is core's internal schedule form;
  - an older version drops a newer one's fields;
  - `lease.json` and history lines have no version;
  - SQLite has no migration path.

  Changing any of that later means migrations; now it's free.
- **One scheduler per store** (H1, H2, H3, M1, M2, M3):
  - two `FileStore` processes starting together both get the lease;
  - Windows file locks fail claims, saves and releases;
  - a sleep or clock step stops a healthy scheduler, or lets a stalled one start a run after another scheduler took
    over.

The rest (M7, M8 and the Lows) is polish the maintainer asked for in the same round. Nothing is published yet, so:
- versions stay core 0.2.0 and store-sqlite 0.1.0;
- their dated CHANGELOG sections (`## 0.2.0 (2026-12-21)`, `## 0.1.0 (2026-12-21)`) are edited in place, and their
  dates are set when the maintainer publishes.

## Decisions confirmed (2026-12-21)

1. **The trigger key gets its own format and a version.**
   - A dedicated serializer with fixed field names, pinned by golden tests, and a key version stored with each entry.
   - A later core that changes the key keeps the old serializers. It computes the old key from the current definition
     and compares, so a deliberate key change never resets counts.
2. **`FileStore` claims take a claim lock**, held only while claiming. A lock a crashed process left behind is broken
   by renaming it aside. Two replicas starting together are then safe.
3. **The docs promise one reset per store, nothing else.**
   - `FileStore`: delete the task's key under `tasks` in `state.json`.
   - `SqliteStore`: `DELETE FROM task_scheduler_tasks WHERE name = …`.
   - Both are done with the scheduler stopped.
   - Every other file, field, table and column is internal and may change between versions. Two things don't count as
     a format promise: deleting a whole store to start over (the directory, the database file, or all
     `task_scheduler_` tables), and error messages that name a file to fix.
4. **The shutdown snippet is fixed in the docs, with no new API.** It handles SIGINT and SIGTERM, ignores a second
   signal while stopping, and exits with code 1 when `stop()` rejects.

**Design choices this plan makes** (not asked; the maintainer may object at review):

5. **Readers keep what they don't understand.**
   - Unknown fields of a task entry and of `state.json` survive a save.
   - A known field that can't be read keeps its stored value, and the task falls back to a safe default (B-table in A2).
   - A field's meaning or type changing bumps the entry's `v`.
6. **Versions and lease timing in the lease.**
   - `lease.json` gets `format`, `version` and the holder's `expiresAfterMs`.
   - Every history line gets `v`.
   - A newer lease version is read for its stable fields, so it is never a crash.
   - A newer history line stops compaction instead of being lost.
7. **SQLite migrations.** `SqliteStore` gets an injectable migration list run inside `BEGIN IMMEDIATE`, and checks
   that its tables exist. The lease row records `expires_ms` too.
8. **The lease keeper asks the store before concluding the lease is lost.**
   - A late tick renews first.
   - A schedule or retry timer that fires on a stale lease waits for that renewal.
   - It fences when the renewal fails, hangs, or nobody renewed for 20 s from the last success.
9. **Stored copies of run records cap `error.stack` and `error.message`**, at the store boundary only. Events and
   snapshots keep the full text.
10. **Fake clock abilities.** `FakeClock` gains `jump()` (time passes without timers firing on the way, like a sleep)
    and `setTime()` (a wall-clock step, either way). `TimerOptions` gains `elapsed` (fire after elapsed time,
    whatever the wall clock does). Both are public, documented and type-tested.

## Words used below

- **Key version:** the version of the trigger and bounds keys stored with each task entry (`keyVersion`). It is
  separate from the entry's `v`.
- **Last success:** the `request.now` of the last successful renewal, or of the claim.
- **Stale lease:** the time since the last success is at least `FENCE_AFTER_MS` (20 s), taking the larger of two
  measures: the wall clock (`now − last success`) and elapsed time (counted by the `elapsed` ticks since the last
  success). A wall clock earlier than the last success counts as stale. So a clock step neither hides a dead store
  nor makes a healthy one look stale.
- **Claim lock:** `claim.lock` in a `FileStore` directory. It exists only while a process claims or releases.

## M0. Clock abilities first (decision 10)

- **Two due points per timer, as `systemClock` has them:** every fake timer has its wall time `at` and an elapsed due
  (its delay at arming, counted on a separate elapsed counter).
  - A wall-clock timer fires when both have passed, because `setLongTimer` waits the delay, then re-checks the wall clock.
  - An `elapsed` timer needs only its elapsed due.
- **`FakeClock.jump(duration)`:** moves wall time and the elapsed counter forward without firing anything on the way,
  then fires every overdue timer in due order: a process that was frozen (a VM pause, a long block). This makes the
  audit's late-tick and stall reproductions possible.
  - It has its own runaway counter: after a jump, many overdue timers firing at one instant is expected, not a loop.
  - The docs say a Linux suspend can leave timers late rather than overdue; `jump` models the frozen process.
- **`FakeClock.setTime(time)`:** sets the wall clock either way and fires nothing. The elapsed counter doesn't move.
- **`TimerOptions.elapsed`:**
  - Fire after `at − now()` milliseconds of elapsed time, as measured when the timer is armed, even if the wall clock
    changes meanwhile.
  - `systemClock` implements it in `time/long-timer.ts`, as a delay mode with no wall-clock re-check, so
    `real-time.test.ts` stays as it is.
  - A custom clock that ignores the option still works, but isn't protected from clock steps. That goes on the
    `TimerOptions` doc and in `persistence.md`.
- **The `Clock.setTimer` doc comment** ("never before it") gains the `elapsed` exception.
- **`api.types.ts`** covers all three.

## A. Stored formats

### A1. Trigger and bounds keys (H4)

- **Where it lives:** `task/trigger-key/` holds one file per key version (`v1.ts`) and `index.ts` (current version,
  `keyFor(version, trigger)`). Callers are unchanged: `scheduler/restore.ts`, `state-saver.ts`, `update.ts`
  (in-memory compare only).
- **Grammar** (v1): `kind` then `;name=value` segments in a fixed order.
  - Numbers are decimal. Lists are comma-joined, sorted as the canonical form keeps them, and empty is `` (nothing).
  - **A segment at its default is omitted.** A later optional field (for example a time zone, roadmap phase 7)
    appears only when set, so every existing key stays identical and needs no key-version bump.
  - Separators can't occur in values: task names match `^[A-Za-z0-9_.:-]{1,80}$`, and numbers are plain or negative
    decimals.
- **Kinds** (the canonical `Schedule` has four; `nth` and last-day inputs are folded into `daysOfWeek` and negative
  `daysOfMonth`):
  - `once;at=<ms>`
  - `every;ms=<ms>`
  - `cron;s=…;m=…;h=…;dom=…;mon=…;dow=…`
  - `window;start=<sec>;end=<sec>;dow=…`
  - `after;parents=<sorted names>;when=<…>[;fanIn=1]`

  Parent order doesn't change when a task runs, so it is sorted. Bounds: `bounds[;from=<ms>][;until=<ms>][;times=<n>]`.
- **The v1 serializer reads the current `Schedule` and `TaskTrigger` types,** so a later change to those types fails to
  compile until the serializer is updated to give the same string.
- **Entries gain `keyVersion: 1`.** Restore works out which key to compare:
  - same key version: compare directly;
  - older: compute that version's key with its serializer;
  - no `keyVersion` (development data from before this plan): treated as a changed trigger, which resets only the
    schedule counts, as today;
  - newer than this core knows: the entry is frozen, like a newer `v`.
- **Tests:**
  - golden keys for every kind, including `dom=-1`, overnight windows, `nth`-derived days, fan-in and every `when`;
  - an injected key-version table, to prove "older version keeps counts" and "newer version freezes and saves
    nothing" without shipping a fake version.

### A2. Entries that survive older and newer versions (H5)

- **`StateSaver` keeps the raw stored entry per task** (from `loaded()`, cleared in `removed()`).
- **Writing an entry:** `toStoredState` writes the known fields first, then the raw entry's unknown fields, then the
  raw values of known fields this version couldn't read.
  - `loaded()` records the text of that same form, so an unchanged restored task causes no save.
  - When the trigger changed (keys differ), unknown fields are dropped too, since they may describe the old schedule.
- **Fields that can't be read:**

  | Field | Restored as | Stored value |
  |---|---|---|
  | `runCount`, `occurrences`, `consecutiveFailures` | entry invalid: task starts fresh, reported (as today) | replaced |
  | `paused` (e.g. a new reason) | paused with reason `user`, reported | kept while the state's `paused` still equals that substitute (compared by value), replaced once it changes |
  | an instant (`lastScheduledFor`, `coveredUntil`, `openSince`, `catchUpTried`) | the schedule counts reset, as for a changed trigger, reported | replaced |
  | a run record (`lastRun`, `lastSuccess`, `lastFailure`) | left out of the snapshot | kept until replaced by a new run |

- **Run records inside state are checked loosely:** `id`, `task` and `startedAt` must be strings, and nothing else is
  checked (`attempt` and `outcome` included).
- **`state.json` keeps unknown top-level fields:** `readState` returns them, and `writeState` writes them back.
- **Versioning rules,** written in `stored-task.ts` and `docs/core/persistence.md` ("Writing a state store"):
  - no `v` bump: a new optional field, a new run outcome, a new pause reason;
  - `v` bump: a changed meaning or type of a field, or a new required field;
  - the docs also say a downgrade across a `v` bump starts those tasks fresh, and that their frozen entries are stale
    when the newer version reads them again.

### A3. `lease.json` and history lines (M4)

- **`lease.json` is `{ format: 'task-scheduler/file-store-lease', version: 1, owner, host, pid, epoch,
  expiresAfterMs, claimedAt }`.**
  - The stable contract is `format`, `owner`, `epoch`, `expiresAfterMs` and the file's modification time. Other
    fields are informational.
  - A newer `version` is read for those fields alone, so a rolling deploy still waits (`STORE_LOCKED`) rather than
    crashing.
  - A wrong `format`, or missing contract fields: `STORE_INVALID` "isn't a lease", with the fix "delete lease.json
    (with the scheduler stopped)" (L1).
- **The holder's expiry counts:** a lease is live while `now − renewedAt < max(request.expiresAfterMs,
  lease.expiresAfterMs)`. This goes in both stores and in core's lease rules. The `SqliteStore` lease row gains
  `expires_ms`. A `storeContract` case covers it.
- **History lines:**
  - Each line is `{ v: 1, seq, run }`. A line without `v` is version 1, which covers today's test fixtures.
  - A line with a newer `v` is left out of listings, but its `seq` still counts.
  - Compaction keeps a newer line's raw bytes while its `seq` is at least the oldest `seq` kept, and drops older ones.
    The file stays bounded and nothing recent is lost.
- **`expiresAfterMs` must be a positive whole number of at most one hour;** anything else is "isn't a lease", so a
  hand-edited value can't lock the store for good. The `max()` applies to both
  branches of `isLive`, the "renewed in the future" branch too.

### A4. SQLite migrations and missing tables (M5)

- **`schema.ts` takes a schema description:** `{ version, migrations, tables }`.
  - `migrations[n]` moves version n to n+1. Each runs inside the existing `BEGIN IMMEDIATE`, bumping `schema_version`
    in the same transaction.
  - Migrations are additive only: a replica still running the old version keeps writing to the migrated database
    until it restarts.
  - The current description has no migrations yet. A test passes a two-version description, so nothing fake ships.
- **The table check:**
  - It runs on every open, including the early return when the version matches.
  - After migrating, every table of the current version must exist; a missing one is `STORE_INVALID` naming it.
  - The docs say a `shared` database runs these schema changes inside the application's file.
- **A reset test** (decision 3) pins the promised reset: `DELETE FROM task_scheduler_tasks WHERE name = ?` on a fresh
  store resets that task. Migrations may never rename that table or its `name` column. The `FileStore` equivalent pins
  `tasks.<name>` in `state.json`.

### A5. Run records (M6)

- **One store-boundary helper caps `error.stack` (8 KB) and `error.message` (2 KB)** by characters, without splitting a
  surrogate pair. It's `toStoredRun` in `store/stored-run.ts`.
  - It is used for `recordRun` (all stores, through `settle.ts`) and for the records saved inside task state.
  - Events, snapshots and `ctx.chain` keep the full text.
- **History readers skip a record that isn't one** (`id`, `task`, `startedAt` strings):
  - `FileHistory` adds the `id` check.
  - `SqliteStore` parses inside a try/catch, before slicing the page, and fetches more rows until the page is full or
    the rows run out.
  - Cursors are unaffected: `f:<seq>` is the line's `seq` field, and `s:<seq>` is the row id.
  - Each store gets its own test, including a page where every row is bad. Corruption is store-specific, so this isn't
    in `storeContract`.
- **Doc comments:** `RunRecord` says records only gain optional fields; `RunOutcome` says it may gain values.

## B. One scheduler per store

### B1. Renew before fencing (H3, L6)

- **The fence clock always runs from the last success.**
  - The claim's `request.now` is the first last success (L6).
  - Each renewal's own `request.now` sets it when the renewal succeeds.
  - Failed attempts never move it.
- **One attempt at a time:** every renewal attempt records when it started and has a 5 s deadline (an `elapsed`
  timer). A tick or the gate (B2) that finds an attempt in flight joins it.
- **The tick** is every 10 s, an `elapsed` timer (B3). Its check runs before the "already renewing" guard.
- **Fencing has exactly three causes:**
  1. a renewal throws `STORE_LOCKED`;
  2. a renewal fails or misses its deadline while the lease is stale at that moment. A non-`STORE_LOCKED` failure is
     retried once, 1 s later, if the deadline allows, so one transient `EBUSY` doesn't fence;
  3. a tick finds the lease stale and an attempt in flight already past its deadline (a hung store).
- **A failing or hung store stays fenced in time across clock steps,** because staleness takes the larger of wall and
  elapsed time. A test: `setTime` back an hour with a hung store still fences within 25 s of elapsed time.
- **Staleness alone never fences:** a stale tick with nothing in flight starts a renewal.
  - A scheduler whose ticks were late (sleep, pause, clock step) renews, and keeps running if nobody took over.
  - A renewal started at 19.99 s that hangs fences at its deadline (24.99 s), before the lease expires at 30 s. Today's
    code has that hole too.
- **What `persistence.md` will say:**
  - A scheduler that slept past its lease expiry, with nobody taking over, renews and carries on.
  - Its runs in flight are not cancelled.

### B2. No timer-started run on a stale lease (M1)

- **The gate:** `PersistHooks.whenFresh(fn)`, with no-op versions in `NO_PERSISTENCE` (`context.ts`) and in the
  forwarding hooks object in `create-scheduler.ts`.
  - Without a state store, or with a fresh lease, it calls `fn` at once, synchronously. Nothing changes for any
    existing test.
  - With a stale lease, it queues `fn` and asks the keeper to renew (joining an attempt in flight, B1):
    - on success, the queued functions run in order;
    - on a fence, they are dropped.
- **The gate wraps the whole timer callback, as its first statement:** before `runtime.timer = undefined` and before any
  state change (`planner.ts`, around lines 78-86). A dropped due therefore changes nothing: the occurrence is neither
  covered nor counted, and the next holder sees it as missed.
- **A queued function re-checks before it runs,** and does nothing if:
  - **schedule timer:** `runtime.timer` is no longer the handle that fired (`pause()`, `update()` or `remove()` disarmed
    or re-armed it), the task was removed or paused, or the scheduler isn't running;
  - **retry timer:** `runtime.retries` no longer has the retry (the `delete` moves into the queued function), or the
    scheduler isn't running.
- **The queue is cleared when `stop()` begins** (`planner.disarmAll`), not at `persistence.stop`, so a renewal that
  succeeds during the grace period can't start anything.
- **While a due is queued,** `nextRunAt` and `list()` show its (past) time. Documented.
- **Gated:** the schedule timer and the retry timer, the paths that fire late after a stall.
- **Not gated:**
  - `trigger()`, since a call from live code is a decision made now;
  - dependents, queue drains and waiting slot starts, since a run ending starts them inside the dispatcher, whose
    lifecycle a hold would break.
- **Each queued function runs inside a try/catch:** a throw is reported through `reportError`, and the rest of the
  queue still runs.
- **A re-arm while a due is queued drops that due,** which is right because the user's action or the schedule
  supersedes it: `update()` of the trigger, `resume()`, catch-up, or an `every` task re-armed when its run ends. A test
  covers the `every` case.
- **The remaining window:** after a stall the renewal tick is overdue too and fires in the same turn. The ungated paths
  have a window of milliseconds with a synchronous store, and at most the 5 s deadline with an async one. Documented,
  and the doc comment says which paths are gated and why.

### B3. A clock set back (M2)

- **The renewal tick and B1's deadline are `elapsed` timers,** so setting the wall clock back doesn't hold renewals for
  hours. A tick that sees `now` earlier than the last success renews at once.
- **The lease rule for a renewal "in the future"** (`store/lease.ts`) already treats a lease renewed more than its expiry
  ahead as expired. That stays.

### B4. `FileStore` claim lock (H1, M8; the release race)

**Taking the lock:**
- **The lock file:** `claim.lock`, created with `openSync(path, 'wx')`. It holds `{ owner, token }`, and its
  modification time is set to `request.now` (`futimes`), the same clock as the lease.
- **`EEXIST`:**
  - **A live lock** (age under 10 s, by `|request.now − mtime|`): try twice more, 20 ms apart, then `STORE_LOCKED`
    "another scheduler is claiming this store". `start()` retries that every 10 s until `claimTimeout`.
  - **A stale lock:** rename it to `claim.lock.<tag>.stale`, delete it, and try to create the lock once more.
- **`EPERM` or `EACCES`** (Windows can report these for a file being deleted): stat the lock.
  - Present: treat it as `EEXIST`.
  - Absent: retry the create at once.
  - Still failing: probe the directory by creating and deleting a scratch file. If the probe works, the lock is busy
    (a delete pending on Windows), so `STORE_LOCKED` "claim lock busy", which `start()` retries. If the probe fails
    too, `INTERNAL` with the path, since that is a real permission problem.

**Safety comes from verification, not from the age.** Inside the lock:
1. Read `lease.json` and `state.json`. The epoch needs both: after a clean `release`, only `state.json` has it.
2. Decide (`mayClaim`) and compute the epoch.
3. Check that `claim.lock` still holds our token.
4. Write the lease with a fresh nonce.
5. Re-read `lease.json`: it must carry our nonce.
6. Check that `claim.lock` **still** holds our token.
7. Delete the lock if it still holds our token.

Steps 1–6 run inside a `try/finally` that deletes the lock if it still holds our token, so a claim that fails or
throws (`STORE_INVALID` at step 1, `INTERNAL` at step 4) never leaves its own lock behind.

- **Failing step 3, 5 or 6** is `STORE_LOCKED` "another scheduler is claiming this store".
  - A lease we already wrote is left in place, because deleting it could race a new holder's write.
  - `start()` retries; the same owner may take its own lease back, or it expires in 30 s.
- **Why step 6 makes it safe:** a process that broke our lock, judging it stale, gets the lock only after our step 6 has
  passed or failed. If it passed, our lease is already written, so that process reads a live lease at its step 1 and
  refuses. Breaking a live lock by mistake therefore costs a retry, never two holders. That covers a fake clock, a
  clock step, and three processes racing for one stale lock.

**What remains:**
- A pause of over 10 s between steps 5 and 6 looks like a crash. If another process breaks the lock and claims
  meanwhile, the paused one fails at step 6 and holds nothing.
- The remaining two-holder window is a pause of over 10 s between steps 3 and 4, so that our write lands after another
  claim. The other holder notices at its next renewal, at most 10 s later.
- `release` has the same window.
- Both windows go in the `FileStore` doc comment and in `persistence.md`, with "use `SqliteStore` when that matters".

**`renew`:**
- If the file's inode changed around its `utimes`, it re-reads `lease.json` in the same call. It throws `STORE_LOCKED`
  unless the owner and nonce are ours. (It may have touched the new holder's file; that's harmless.)
- A missing lease (`ENOENT`) is `STORE_LOCKED`.
- On file systems with no inode numbers (FAT, exFAT), the check falls back to size and modification time.

**`release`** takes the claim lock with up to 10 tries (a waiting replica may hold it for an fsync), re-reads the lease,
and deletes it only if it carries this owner and nonce. If it can't get the lock, the lease is left to expire (30 s)
and that is reported once; documented.

**Cleanup** runs inside the claim lock after a successful claim, and is best effort:
- it deletes temp files (`*.tmp`) and `claim.lock.*.stale`;
- no other claimer can be writing a lease temp then, and a zombie's state temp is better gone;
- failures are ignored.

### B5. Windows file locks (H2)

- **`store/fs-retry.ts`:** `retrying(op, { sleep })` retries on `EPERM`, `EBUSY` and `EACCES`, on win32 only, bounded
  at 10 tries 30 ms apart.
  - It is used for `rename`, `unlink`, `utimes` and creating the claim lock.
  - The final error says "close whatever has it open (an editor, antivirus, a backup)".
- **`sleepSync(ms)`** (`Atomics.wait`) lives in `time/sleep-sync.ts`. `real-time.test.ts` gains `Atomics.wait` with
  that home.
- **`FINAL_SAVE_TRIES` waits 100 ms between tries,** through the clock (an `elapsed` timer).

### B6. History after losing the lease (M3, L2)

- **A `FileStore` that claimed records a run only while it still holds the lease.**
  - After a takeover, or after its own `release`, `recordRun` throws `STORE_LOCKED`.
  - The scheduler treats `STORE_LOCKED` from `recordRun` like one from a save: it fences once, and doesn't report
    each record.
  - A `FileStore` that never claimed (history only) records as today.
- **`SqliteStore` keeps accepting records:** rows can't collide, and the record is of a run that really happened.
  - The `Store` doc for `recordRun` and "Writing a state store" say: a store may refuse records from a scheduler that
    lost the lease (`STORE_LOCKED`), and the scheduler then fences.
  - A `storeContract` case: `STORE_LOCKED` is the only refusal allowed.
- **`FileHistory` reloads on the file mark** (inode, size, modification time), in `list()` and before compacting.
  - This narrows, but doesn't close, a race with a writer that isn't the holder.
  - That writer can only be a scheduler that is about to fence.

## C. Smaller fixes

- **C1, short writes (M7):** `writeAtomic` writes with `writeFileSync(fd, text)`, and removes the temp file on any
  failure before the rename.
- **C2, the final save (L3, L4):**
  - When every try fails, it reports `INTERNAL` "the final save failed; changes since <time> are lost", past the error
    dedupe.
  - For async stores, it waits at most the rest of the grace period (at least 5 s; an `elapsed` timer). A save still
    running after that lands on a store whose lease is released, and stores refuse it by owner (contract).
- **C3, remove before start (L5):** `Persistence.removed` does nothing while the saver isn't active (before or during
  the claim). A regression test goes in `test/scheduler/regressions.test.ts`.
- **C4, SqliteStore (L8, L9):**
  - `saveTasks` wraps a serialization failure in `INVALID_ARGUMENT` naming the task. `FileStore` gets the same.
  - `history({ tasks })` with more than 500 names filters in JS.
- **C5, directory fsync (L12):** `syncDir` ignores `EINVAL` and `ENOTSUP`, since the file itself was flushed.

## D. Docs

- **Reset only (decision 3):**
  - `docs/core/persistence.md` (around lines 145–157 and 242–262) and the store-sqlite README keep one reset each,
    plus "delete the whole store to start over".
  - Everything else is called internal.
  - Code comments promising hand edits change too: `file-state.ts:51` and `stored-task.ts:3-8`.
- **Shutdown (decision 4):**
  - Fix the snippet in all three copies: `packages/core/README.md:43`, `packages/store-sqlite/README.md:21-26` and
    `docs/core/persistence.md:240`.
  - Add "always call `stop()`, also in scripts" (L10).
- **`persistence.md`:**
  - **The lease:** sleep and clock steps (B1–B3).
  - **The `FileStore` window (B4)**, and the files table, which gains `claim.lock`.
  - **"One holder"** (around line 172).
  - **Operating notes (L7, L14):**
    - local disk only;
    - macOS `fsync`;
    - Docker's 10 s stop timeout versus `gracePeriod`;
    - `chown` for a root-owned volume;
    - `createId` must be unique across restarts;
    - `historyLimit` trims at the next run;
    - `':memory:'` loses everything at `close()`;
    - in a shared SQLite database, each call blocks for up to 0.35 s while the application writes.
  - **"Writing a state store":** the versioning rules (A2, A5), `recordRun` refusals (B6), and the holder's expiry
    (A3).
- **AGENTS.md and the code map** get the new files.

## Errors, events, exports

- **No new error codes or events.**
- **New messages:**
  - a newer history version;
  - "another scheduler is claiming this store";
  - "the final save failed";
  - "close whatever has it open";
  - missing SQLite tables.
- **Public additions:**
  - `TimerOptions.elapsed`;
  - `FakeClock.jump()` and `FakeClock.setTime()`;
  - the doc-comment changes on `RunRecord`, `RunOutcome` and `RunError`.

  `PersistHooks` stays internal.

## Module layout

Files that would pass 250 lines are split up front.

| File | Layer | Job |
|---|---|---|
| `time/long-timer.ts` | time | Gains the `elapsed` delay mode (M0) |
| `time/sleep-sync.ts` | time | `sleepSync` (`Atomics.wait`), the only home (B5) |
| `testing.ts` → `time/fake-clock.ts` | time | The fake clock with `jump` and `setTime`, split out of `testing.ts` (M0) |
| `task/trigger-key/v1.ts`, `task/trigger-key/index.ts` | task | Versioned keys (A1); `task/trigger-key.ts` goes |
| `store/stored-task.ts` + `store/stored-task-read.ts` | store | Writing entries / lenient reading and the field table (A2) |
| `store/stored-run.ts` | store | `toStoredRun` (caps) and the loose record check (A5) |
| `store/fs-retry.ts` | store | Windows retries (B5) |
| `store/file-io.ts` + `store/file-write.ts` | store | Reading and paths / atomic writes, appends, removal (C1, C5); `file-io.ts` is at 231 lines |
| `store/file-claim.ts` | store | The claim lock: take, verify, break, release (B4) |
| `store/file-store.ts` | store | Uses `file-claim`; the `recordRun` check (B6) |
| `scheduler/lease-keeper.ts` + `scheduler/lease-renewal.ts` | scheduler | Claim and release / renew, deadline, stale gate (B1–B3) |
| `scheduler/state-saver.ts` | scheduler | Raw entries (A2), the final save report and bound (C2); split off `final-save.ts` if needed |
| `packages/store-sqlite/src/migrations.ts` | – | The schema description and migration loop (A4) |

## Milestones

The order is formats first (they're what gets expensive after publishing), then the riskier behaviour changes once
the fake clock can test them.

- **M0, clock abilities:** step 1.
- **M1, formats:** steps 2–6.
- **M2, FileStore:** steps 7–10. H1 and H2, fewer moving parts than the keeper.
- **M3, the lease keeper:** steps 11–13.
- **M4, polish, docs, close-out:** steps 14–19.

Steps 3, 4, 7, 8, 9 and 10 all touch the `FileStore` files. Do them in order.

## Checklist

- [x] 1. `FakeClock.jump`, `FakeClock.setTime`, `TimerOptions.elapsed` (system and fake clocks), split `testing/fake-clock.ts`; docs and type tests (M0).
- [x] 2. Versioned trigger and bounds keys in `task/trigger-key/`, `keyVersion` in entries, golden tests, injected-version tests (A1).
- [x] 3. Lenient entries: raw entry kept, the field table, loose records, `state.json` top-level fields, no spurious saves; tests in both stores (A2).
- [x] 4. `lease.json` format, version and `expiresAfterMs`; the holder's expiry in core's lease rules and `SqliteStore` (`expires_ms`), with a contract case (A3).
- [x] 5. `v` on history lines, newer lines' raw bytes kept through compaction while recent; fixtures updated (`file-history.test.ts`, `file-store-restart.test.ts`, `file-store.test.ts`, `lease.test.ts`) (A3).
- [x] 6. SQLite schema description, migration loop, table check, reset tests for both stores; `toStoredRun` caps and skipping bad records in both stores (A4, A5).
- [x] 7. Split `file-io.ts`; `fs-retry.ts` and `sleepSync` with the guard rule; full writes and temp cleanup; `syncDir` codes (B5, C1, C5).
- [x] 8. `file-claim.ts`: the seven claim steps, deterministic tests (fresh lock, stale lock, the lock taken away before step 3 and before step 6, three claimers on one stale lock, a clean release then a claim keeps the epoch rising, `EPERM` with no lock), and a multi-process test asserting one winner per round (B4).
- [x] 9. `renew` and `release` hardening, cleanup inside the lock (B4).
- [x] 10. `recordRun` only by the holder, fence on its `STORE_LOCKED`; reload on the file mark; contract case (B6, L2).
- [x] 11. Lease keeper: fence clock from the last success, one attempt in flight with a deadline, the three fence causes, one retry; tests with `jump` (a sleep with a healthy store keeps running, after a takeover fences, a hung store fences before 30 s, a renewal started at 19.99 s that hangs) (B1, L6).
- [x] 12. `whenFresh` gate wrapping the schedule and retry timer callbacks, the re-checks, the queue cleared at `stop()`; tests: the audit's stall reproduction, `pause()`/`update()`/`remove()`/`stop()` while a due is queued, a retry abandoned while queued, a dropped due seen as missed by the next holder (B2).
- [x] 13. `elapsed` renewal timer; a `setTime` back by an hour renews within 10 s (B3).
- [x] 14. Final save: report and bound, `elapsed` pauses between tries (C2, B5).
- [x] 15. Remove before start keeps the entry (C3).
- [x] 16. `SqliteStore` and `FileStore` serialization errors; large task filters (C4).
- [x] 17. Docs (D), AGENTS.md and the code map.
- [x] 18. CHANGELOGs (core 0.2.0, store-sqlite 0.1.0) edited in place; audit findings marked fixed, audit `resolved`.
- [x] 19. `npm run check`, `npm run examples` and `npm run smoke` green on Windows locally and on CI (Linux and Windows).

**Test notes:**
- Windows-only tests (holding a file from a child process) are `itIf(win32)`. The retry bound is also tested
  everywhere, through an injected `sleep` and a failing operation.
- The multi-process claim test spawns 3 `node` children with a barrier file, 20 rounds, and a 60 s timeout. It runs in
  core's project; store-sqlite can't spawn children through its Vitest alias.

## Not in this phase

- A tool to move state between `FileStore` and `SqliteStore` (the formats allow one later).
- Gating `trigger()`, dependents, queue drains and slot starts on the lease (B2 explains why and the window).
- A `shutdown` helper in core (decision 4).
- Renaming SQLite columns: they are internal (decision 3).

## Review notes

**Pass 1 (2026-12-21):** three reviewers, given the plan and the code: missed surfaces and unverified claims; time,
failure and concurrency; compatibility, design rules and testability. Changes:
- **B1:** "fence 20 s after the first failed renewal" would fence at lease expiry, giving up the safety margin (found by
  all three). The fence clock now always runs from the last success; a hung renewal is fenced too.
- **B2:** holding launches in the dispatcher clashed with `stop()`, overlap, slots and `settled()`. Now only the two
  late-firing timer callbacks are gated, before anything enters the dispatcher.
- **B4:**
  - Breaking a stale lock had a steal race (ABA).
  - A paused claimer could write after its lock was broken.
  - The lock's age had no clock that works with the fake clock.

  The fix: safety now comes from verifying the lock and the lease around the write, age is judged on `request.now`, and
  the remaining 10 s window is documented. `release` takes the lock too.
- **A3:**
  - Refusing a newer `lease.json` would crash old replicas in a rolling deploy, so a newer lease is now read for its
    stable fields.
  - Keeping newer history lines through compaction doesn't fit the index, so they now stop compaction instead.
  - The holder's `expiresAfterMs` is recorded, so versions with different timings agree.
- **A1:**
  - "Omit at default" grammar, so time zones can come later without a key bump.
  - Sorted parents.
  - What a missing `keyVersion` means.
  - One file per version.
  - Injected-version tests.
- **A2:**
  - An unreadable `paused` now keeps the task paused.
  - Unreadable instants reset the schedule counts.
  - Unknown fields are dropped on a trigger change.
  - Unknown top-level `state.json` fields are kept.
  - The saved text form avoids a spurious save at every start.
- **A4:** an injectable schema description (nothing fake ships), the table check on every open, and reset tests that
  pin decision 3.
- **A5:** caps moved to the store boundary, so events keep the full text, and `message` is capped too. SQLite parses
  before slicing.
- **M0 added** (fake clock abilities), since the late-tick, stall and clock-back tests couldn't be written. Files over 250
  lines are split up front. Checklist items are smaller and ordered by the files they touch.
- **Claims checked and true:**
  - `start()` retries `STORE_LOCKED` until `claimTimeout`.
  - `Clock` and `TimerOptions` are public.
  - Canonical lists are sorted and unique.
  - Task names can't contain `,;=`.
  - `task/` and `store/` are on the same layer.
  - The L5 and M7/M8 behaviour is as the audit describes.

**Pass 2 (2026-12-21):** one reviewer on the redesigned mechanisms. Changes:
- **B4:**
  - Three processes racing for one stale lock could still give two holders, since the nonce check misses "B writes, C
    writes". A final lock check (step 6) closes it.
  - Reading `state.json` after the write broke the epoch after a clean release, leaving a scheduler that can't save.
    Both files are now read first.
  - A failed claim leaves its lease, since deleting it could race.
  - `EPERM` or `EACCES` on create can be a real permission error.
  - `renew` re-reads in the same call when the file changed, and `release` re-reads before deleting.
- **B2:**
  - The gate wraps the whole callback, before any state change.
  - A queued function re-checks the timer handle, pause, removal and retries.
  - The queue is cleared when `stop()` begins.
  - The ungated paths and their window are stated.
- **B1:** a renewal started by the gate made the next tick fence a healthy scheduler. Attempts are now joined, every
  attempt has a deadline, and fencing has exactly three causes, with one retry for a transient error.
- **A3:**
  - "Newer lines stop compaction" grew the file forever after a downgrade. Compaction now keeps recent newer lines'
    raw bytes.
  - `expiresAfterMs` is validated.
- **M0:** fake timers fire when both their wall time and their elapsed delay have passed, like `systemClock`'s; `jump`
  has its own runaway counter.

**Pass 3 (2026-12-21):** one reviewer on B4's claim steps and B1 and B2's timing. No duplicate run, second holder or
stuck scheduler remains beyond the documented window. Six smaller changes:
- **B1:** staleness takes the larger of wall and elapsed time, so a clock step can't hide a dead store or fence a
  healthy one.
- **B4, claim and lock:**
  - Steps 1–6 run inside `try/finally`, so a failed claim never leaves its lock behind.
  - Step 7 deletes the lock only if it holds our token.
  - A busy lock on Windows becomes `STORE_LOCKED`, which `start()` retries, not `INTERNAL`.
- **B4, release:** it takes the lock with up to 10 tries.
- **B2:** each queued function runs inside a try/catch, and re-arms that drop a queued due are named and tested.
- **A3:** `expiresAfterMs` is capped at one hour.

**Verdict: ready for coding.** The remaining risks are below. None needs a decision from the maintainer beyond
reviewing design choices 5–10.

## Risks

- **B2's gate sits on the planner's hot path.** It must be a synchronous pass-through without a state store or with a
  fresh lease. All existing fake-clock tests pass unchanged; that's the check.
- **B4's remaining window:** two `FileStore` holders for up to 10 s if a claimer pauses for over 10 s between checking
  its lock and writing the lease (the same for `release`). It is documented.
  `SqliteStore` has no such window.
- **A2 keeps unknown fields:** a field a newer version later stops using stays in entries an older version saved. It is
  harmless (ignored), and removed when the newer version saves.
- **M0 grows `/testing`:** `jump` and `setTime` become public. They are what users need to test sleep and clock steps
  too.

## Changes while building

- **2026-12-22, M0 (step 1):**
  - **The fake clock lives in `time/fake-clock.ts`,** not `testing/fake-clock.ts`. A `testing/` folder would be a new
    area needing a layer in `import-layers.test.ts`, while `time/` is already the bottom layer and the fake clock needs
    only `time/` modules. `testing.ts` re-exports it, and the `setImmediate` home in `real-time.test.ts` moved with it.
  - **`setLongTimer` counts the elapsed wait itself** (the delay is taken once, when the timer is set, then each chunk
    is subtracted), so `elapsed` timers need no second clock and stay in the guard's one home for `setTimeout`.
  - **`setTime` is synchronous** (it fires nothing), and `jump` allows as many firings at one instant as there were
    timers pending, on top of the loop cap.
- **2026-12-22, M1 (steps 2-6):**
  - **Existing v1 segments are always written;** "omit at default" is the rule for fields added later. The serializer
    takes every field out of the trigger, so a new one fails to compile until it is written into the key.
  - **Entry fields are written in one fixed order.** Before, a restored task whose fields had been saved in another order
    was saved again at start for no reason. An unreadable value is written back in its field's own place.
  - **A readable `paused` is written back as stored too,** so extra fields inside it survive as well.
  - **All unreadable fields of an entry go into one `STORE_INVALID` report,** run records included (the table above
    didn't say so for them). A time no `Date` can hold counts as unreadable, since printing it made `start()` throw.
  - **Compaction keeps every newer history line,** not only recent ones, and doesn't count them towards its limit. With
    A3's rule, a downgrade with over 1,000 newer lines would have dropped them all at its first claim, and lines that
    stay but are counted would trigger a compaction at every append. The file stays bounded: only the newer version
    adds such lines.
  - **`FileLease` no longer reads `host` and `pid`:** they are only written, for people.
  - **The SQLite schema description is `{ migrations, tables }`.** Its version is the number of migrations, and the first
    one creates the tables, so "create" and "migrate" can't drift apart.
  - **An invalid or over-an-hour `expires_ms` in SQLite is ignored** (the request's expiry counts), rather than refused.
- **2026-12-22, M2 (steps 7-10):**
  - **The claim lock is its own file, `store/claim-lock.ts`;** `store/file-claim.ts` has the claim and release steps on
    top of it. The reading half of the file operations stays in `file-io.ts`, the writing half is `file-write.ts`.
  - **Step 3's check runs right before the rename,** after the lease's temp file is written and flushed. A flush can take
    tens of milliseconds, which would otherwise sit between the check and the write.
  - **A broken lock is checked after it was moved aside.** Two processes may judge one lock stale, and the slower one then
    moves the faster one's new lock. It sees that by the mark, and gives up instead of claiming.
  - **A scheduler waiting for a live lease never takes the lock:** it reads the lease first. So a waiting replica isn't in
    the way of the holder's `release`.
  - **A claim whose write fails because its lock was broken** (the other claimer cleaned up its temp file) is
    `STORE_LOCKED`, which `start()` retries, not `INTERNAL`.
  - **Windows retries also cover opening a file to read or append,** which fails there too (`EBUSY`, measured). Writing
    isn't repeated once a file is open.
  - **`release` has no `now` of its own,** so it uses the last request's. A waiting replica may then judge its lock stale;
    that's harmless, since the replica finds a live lease or none.
  - **History compares the file's size after its own append** with what it should be, so a line somebody else added just
    before isn't missed.
  - **The multi-process test counts every `claim()` that returned,** not who still held the store later. The first version
    of the test passed with the lock removed; this one fails.
- **2026-12-22, M3 (steps 11-13):**
  - **`scheduler/lease-renewal.ts` has the renewing, the fence and the gate;** `lease-keeper.ts` keeps claiming and
    releasing. `FENCE_AFTER_MS` is now `STALE_AFTER_MS`, since being stale no longer fences by itself.
  - **A synchronous store renews synchronously,** without a promise in between. After a sleep, `FileStore` and
    `SqliteStore` have answered before the due run's timer callback returns.
  - **The second try comes only on a stale lease.** On a fresh one, the next tick is the second try. So a store that
    fails from the start fences at 21 s instead of 20.
  - **A deadline that fires much too late is extended once** (B1 didn't have this). A process that slept in the middle of
    a renewal wakes with its deadline overdue, before the answer could be read, and would have fenced for nothing.
  - **No queue to clear at `stop()`:** the re-checks do it. `stop()`, `pause()`, `update()` and `remove()` drop the timer
    handle or the retry, so a queued function finds it gone. The queue goes when renewing stops.
  - **The next tick is counted from the start of each renewal,** also one the gate started, so elapsed time counted in
    ticks stays right.
  - **The first renewal is counted from the claim's request** (L6): a claim that took 8 s is renewed 2 s later.
- **2026-12-22, M4 (steps 14-18):**
  - **Time limits for more than the final save:** a history write, a `release` or a cancelled `claim` that hangs would hold
    up `stop()` just the same (`scheduler/settles-within.ts`). History writes and the save each have their own limit, so
    a hanging history write doesn't cost the save. The save's limit is at most 30 s, even with a longer grace period.
  - **A long task filter goes to SQLite as one JSON array** (`json_each`), not filtered in JS: it still uses the
    `(task, seq)` index and has no limit.
  - **The shutdown snippet needs no flag for a second signal:** `stop()` returns the first call's promise, so
    `process.on` instead of `once` is enough.
  - **macOS `fsync` was a wrong finding for `FileStore`** (L14): Node already asks for a full flush. SQLite doesn't by
    default, so that is documented for `SqliteStore`.
  - **Step 19:** CI is green on `650a670`: the check, examples and smoke test on Linux, and the test suite on Linux and
    Windows with Node 24 and the latest Node. The check, examples and smoke test also pass on Windows locally.
