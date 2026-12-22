---
type: audit
title: Persistence before the first release
status: resolved
created: 2026-12-21
updated: 2026-12-22
scope: packages/core, packages/store-sqlite
related: [../../plans/202612/plan_20261221_persistence-hardening.md, ../../plans/202612/plan_20261204_phase-3-persistence.md, ../../core/persistence.md]
---

# Audit: persistence before the first release

**Date:** 2026-12-21 · **Auditor:** Claude Code (Opus 5.5), five parallel specialists · **Audited:** `master` @ `c87da4b`
(core 0.2.0 and store-sqlite 0.1.0, not yet published)
**Scope:** the scheduler's persistence (`scheduler/persistence`, `lease-keeper`, `state-saver`, `restore`,
`catch-up`, `open-occurrences`), `FileStore` (`store/file-*`), `SqliteStore` (`packages/store-sqlite`), and every
stored format. **Checklist categories:** 5, 6, 9, plus a dedicated review of the stored formats.
**Method:** code review with event sequences written out; reproductions with the fake clock, real files and two real
processes on Windows 11 (NTFS, Node 24.18). `file:line` refs are as of `c87da4b` and may drift.

Severity meaning: **HIGH** = two schedulers running the same tasks, lost or reset state, a scheduler that stops for
no reason, or a stored format that can't evolve without losing users' data · **MEDIUM** = needs unusual but possible
timing or input, or a format gap that gets expensive after publishing · **LOW** = polish, error text, docs.

Tags: `verified` = re-read at the cited line (or re-run) by the lead auditor; `agent-reported` = a specialist
reproduced or read it and the lead did not re-check it.

---

## 1. Verified working (no action needed)

- **SqliteStore lease checks:** `claim`, `renew`, `saveTasks` and `release` read and write the lease inside one
  `BEGIN IMMEDIATE`; a busy or failed transaction is rolled back and the connection stays usable. Eight processes
  creating the schema at once left no partial schema. The copied lease rules match core's.
- **Saves are fenced:** a scheduler that lost the lease can't overwrite the new holder's state (owner check in both
  stores, plus the epoch check in `FileStore`). A `STORE_LOCKED` during a save fences once.
- **Stop and start ordering:** a stop during the claim, a hung renewal (fenced by timer at 20 s), a stop while a save
  is in flight (queued, then saved), a failed final save (stop still resolves and releases), `start()` after a
  rejected claim: all clean, with no timers left and no unhandled rejections.
- **Restore:** entries a newer version wrote stay frozen and are never overwritten; an invalid entry resets only its
  task and is reported; a trigger or bounds change resets the right counts; clocks set back are clamped.
- **Catch-up and countdowns:** `findOwed` is right for cron, window, `every` and one-off schedules; `catchUpWithin`
  is inclusive; a catch-up run is tried once and can't loop; `every` countdowns don't drift across restarts.
- **Atomic replace:** a crash at any step leaves the old or the new `state.json`; a torn `runs.jsonl` tail is cut at
  claim; sequence numbers never go backwards, even if one of the two files is lost.
- **Formats that are already right:** `state.json` has `format` and `version` and refuses a newer one for the whole
  store; each task entry has `v`; SQLite has `schema_version` in its own table and leaves `user_version` alone;
  cursors are prefixed per store (`f:`, `s:`, `m:`), so one store's cursor fails clearly in another; timestamps are
  UTC epoch ms or ISO `Z` strings.
- **Owner identity:** `<host>:<pid>:<uuid8>` is unique across restarts and containers that all run as pid 1.
- **Costs:** a save with 500 tasks takes about 4 ms (`FileStore`, flushed); 5000 tasks about 20 ms; a renewal
  under 0.3 ms; history compaction at most 16 ms per call.

## 2. Findings

### 🔴 HIGH

#### H1: Two processes starting together can both claim a `FileStore` and both run tasks (`verified`, re-run)
- **✅ FIXED 2026-12-22:** claims and releases take turns through `claim.lock`, checked again around the lease write; a nonce per claim, and `renew` re-reads a lease that changed (`89599f9`). Three real processes race in `file-claim-processes.test.ts` (60 rounds, exactly one claim). One narrow window stays, documented in `persistence.md`.
- **Where:** `packages/core/src/store/file-store.ts:81-100` (`claim`), `store/file-cache.ts:35-39` (`wrote`),
  `file-store.ts:102-107` (`renew`).
- **Defect:** `claim` reads `lease.json`, decides, then writes it, with nothing atomic in between. Worse, the loser's
  `files.lease.wrote(claimed)` stamps the **winner's** file mark next to the loser's own lease, and each later
  `renew` re-stamps it. The loser's renewal check therefore keeps passing, so it finds out only when the two
  schedulers' saves collide (same epoch, `STORE_LOCKED` for whoever saves second), not "at its first renewal" as
  the Phase 3 plan assumed.
- **Scenario:** two replicas start within a few ms against an expired or missing lease. Reproduced: both claims
  succeed in 21 of 25 rounds; in 5 rounds both first saves succeed too.
- **Suggested fix:** serialise claims with an atomic primitive: a claim lock (`mkdirSync` of `claim.lock`, broken
  when stale by renaming it aside to a unique name), held only for the claim. Read `state.json` after writing the
  lease. Never let the cache take a mark it didn't verify: `renew` keeps the cached lease only if the file's inode
  is unchanged.
- **Acceptance:** a test with N child processes claiming one directory at the same instant, over 100 rounds: exactly
  one succeeds, the others get `STORE_LOCKED`, and every loser's `saveTasks` and `renew` is refused.

#### H2: On Windows, a file open in another process fails claims, saves and the release, with no retry (`verified`, re-run)
- **✅ FIXED 2026-12-22:** file operations are retried for about 0.3 s on Windows, and the error says to close the other program (`89599f9`). The tests hold the file with an exclusive open instead of a child process.
- **Where:** `store/file-io.ts:168` (`renameSync`), `file-io.ts:216` (`unlinkSync`), `scheduler/lease-keeper.ts:71`
  (non-`STORE_LOCKED` claim errors reject `start()` at once), `scheduler/state-saver.ts` (`FINAL_SAVE_TRIES = 3`, back
  to back), `lease-keeper.ts:122-124` (one `release` attempt).
- **Defect:** Windows refuses to rename over, or delete, a file another process has open without delete sharing
  (`EPERM`, `EBUSY`). Antivirus, backup tools, indexers and editors do exactly that.
- **Scenario:** a script reads `state.json` in a loop: 4695 of 5178 saves fail with `EPERM`. A held `lease.json` makes
  `start()` reject with `INTERNAL`; at `stop()` the final save and the release are lost, so the next start waits 30 s
  and reports a crash.
- **Suggested fix:** on win32, retry `rename` and `unlink` on `EPERM`/`EBUSY`/`EACCES`, bounded (for example 10
  tries over about 300 ms, waiting with `Atomics.wait`). The final message names the likely cause ("close whatever
  has it open: an editor, antivirus, a backup").
- **Acceptance:** a unit test with a rename that fails twice and then succeeds; a Windows-only test that holds the
  file from a child process for 200 ms and asserts the save succeeds.

#### H3: A sleep or clock step of 10 s or more makes a healthy scheduler stop itself (`verified`)
- **✅ FIXED 2026-12-22:** a late tick renews first, and only failing, hanging or taken-over renewals fence (`a40fe1b`).
- **Where:** `scheduler/lease-keeper.ts:152-156` (`#renew`), `FENCE_AFTER_MS` at `:13`.
- **Defect:** on a late renewal tick, the keeper fences as soon as 20 s passed since the last renewal, before it
  tries to renew. But a holder may renew after expiry as long as nobody took over (both stores, documented), so a
  renewal attempt would simply succeed.
- **Scenario:** a laptop sleeps 5 minutes, a VM is paused, NTP steps the clock, or a task blocks the event loop for
  10 s: the scheduler logs `STORE_LOCKED: no lease renewal succeeded for 20s`, cancels its runs and stops, with no
  other scheduler anywhere. Reproduced with a clock step of +10 s.
- **Suggested fix:** a late tick renews first and fences only if that renewal fails. Keep the 20 s fence for renewals
  that were *tried* and failed.
- **Acceptance:** fake-clock tests: one 45 s jump with a healthy store keeps the scheduler running and renews; the
  same jump after another scheduler took over fences; the same jump with `renew` failing fences.

#### H4: The stored trigger key is core's internal schedule form, so a core upgrade can reset every task's counts (`verified`)
- **✅ FIXED 2026-12-22:** the stored key has its own format and version, pinned by golden tests (`2994200`).
- **Where:** `task/trigger-key.ts:8-14`, compared at `scheduler/restore.ts:35-38`.
- **Defect:** the `trigger` stored with each task is `JSON.stringify(['schedule', <normalized schedule>])`, for
  example `{"kind":"interval","everyMs":300000}` or a cron with expanded arrays. Field names, key order and the
  normalization itself become part of the stored format without anyone deciding so.
- **Scenario:** 0.3.0 renames `everyMs`, adds a defaulted field, or fixes a normalization bug. Every stored entry's
  key differs, so restore drops `lastScheduledFor`, `coveredUntil`, `openSince` and `catchUpTried` and sets
  `occurrences` to 0. Missed runs are forgotten and `times`-limited tasks may run again, with only an info log.
- **Suggested fix:** build the key from a dedicated, documented serializer with fixed field names, pinned by golden
  tests; store a key version, and when only the version differs, recompute the key and keep the counts.
- **Acceptance:** golden tests listing the exact key of each schedule kind; a test that a stored entry with an older
  key version keeps its counts.

#### H5: An older version loses a newer version's fields on its next save, and a new value destroys the whole entry (`verified`)
- **✅ FIXED 2026-12-22:** unknown fields are written back, and one unreadable field no longer costs the entry (`2994200`).
- **Where:** `store/stored-task.ts:5-8` (the promise), `:67-80` (`parseState` copies known fields only), `:24-25` and
  `:48-65` (strict lists of outcomes and pause reasons), `scheduler/restore.ts:21-31`.
- **Defect:** the doc comment says version 1 "only ever gains optional fields, and readers ignore fields they don't
  know", but a reader that ignores a field also drops it when it saves. And a value outside today's lists (a new
  outcome in `lastRun`, a new pause reason) makes the entry `invalid`, which resets the task and replaces the entry.
- **Scenario:** a rollback from 0.3.0 to 0.2.x (a bad deploy) runs for a minute: every task's new fields are gone, and
  any task with a new outcome loses its counts, pause and catch-up state.
- **Suggested fix:** keep unknown top-level fields through a save (merge the known state over the stored object);
  check run records loosely (`id`, `task`, `startedAt`) and keep unknown outcomes as they are; write down the rule for
  what needs a `v` bump.
- **Acceptance:** tests: an entry with an unknown field keeps it after a save; an entry whose `lastRun.outcome` is
  unknown restores its counts.

### 🟠 MEDIUM

#### M1: After a long stall, a due run can start after another scheduler took over (`agent-reported`, reproduced)
- **✅ FIXED 2026-12-22:** due schedules and retries wait for the renewal of a stale lease (`a40fe1b`).
- **Where:** `scheduler/lease-keeper.ts:150-160`, `scheduler/dispatcher.ts:63-93` (no lease check before a run).
- **Scenario:** the holder freezes for 40 s; another scheduler claims at 35 s; on wake the task timer fires before the
  renewal timer, so the run starts at 45 s, and only then is the scheduler fenced. A duplicate run.
- **Suggested fix:** with a state store, a run doesn't start while the last successful renewal is older than the fence
  time: renew first (same path as H3), then start or fence.
- **Acceptance:** the reproduction above as a regression test: no `run:started`, and the scheduler ends fenced.

#### M2: A clock set back stalls renewals, and a waiting scheduler can take a live lease (`agent-reported`, reproduced)
- **✅ FIXED 2026-12-22:** renewals count elapsed time, so a clock step doesn't hold them up (`a40fe1b`).
- **Where:** `time/long-timer.ts:38-44` (re-arms for `at - now()`), `scheduler/lease-keeper.ts:144-147`.
- **Scenario:** the clock goes back 1 hour: the renewal timer waits an hour plus 10 s, so nothing renews. A standby,
  whose clock is also an hour back, sees `renewedAt` more than 30 s in the future, treats it as expired and takes over
  while the holder keeps running until its next save.
- **Suggested fix:** the renewal timer notices a backward step (the time left is longer than one renewal interval) and
  renews at once.
- **Acceptance:** a fake-clock test that sets the time back an hour: a renewal happens within 10 s.

#### M3: A scheduler that lost the lease still writes history, and its compaction can erase the new holder's runs (`agent-reported`, reproduced)
- **✅ FIXED 2026-12-22:** a `FileStore` that claimed records runs only while it holds the lease, and `STORE_LOCKED` fences the scheduler (`89599f9`).
- **Where:** `store/file-store.ts:68-70` (`recordRun` has no lease check), `store/file-history.ts:103-114, 143-148`.
- **Scenario:** after a takeover the old holder records a run: `runs.jsonl` holds sequence 1 twice, which breaks
  cursors. With a small `historyLimit`, its compaction rewrites the file from its own stale index and the new holder's
  runs disappear.
- **Suggested fix:** a store that claimed checks it still holds the lease before recording (`STORE_LOCKED` otherwise);
  compaction re-reads the file first if its size changed.
- **Acceptance:** a test: A claims, B takes over, A's `recordRun` throws `STORE_LOCKED` and sequences stay unique.

#### M4: `lease.json` and the lines of `runs.jsonl` carry no version, and compaction drops lines it can't read (`agent-reported`)
- **✅ FIXED 2026-12-22:** `lease.json` and history lines have versions, and newer lines survive compaction (`2994200`).
- **Where:** `store/file-lease.ts:21-41`, `store/file-history.ts:16-29, 143-149`.
- **Scenario:** a later version changes the lease or adds a line type. An older version reports a newer lease as
  "isn't a lease" (looks like corruption), and silently skips newer history lines, then deletes them at compaction.
- **Suggested fix:** add `format` and `version` to `lease.json` and `v` to every history line; refuse a newer version
  with the "written by a newer version" message; compaction keeps lines it doesn't understand.
- **Acceptance:** tests for a newer lease (clear message) and a newer history line (kept through compaction).

#### M5: The SQLite schema has a version but no migration path (`agent-reported`)
- **✅ FIXED 2026-12-22:** migrations run in one transaction, and missing tables are named (`2994200`).
- **Where:** `packages/store-sqlite/src/schema.ts:111-142`.
- **Scenario:** 0.2.0 bumps `SCHEMA_VERSION` to 2: a version-1 database passes the checks, nothing migrates, and the
  store runs version-2 SQL against version-1 tables.
- **Suggested fix:** a migration list run inside `BEGIN IMMEDIATE` (from the stored version up to the current one, the
  version bumped in the same transaction); check that every table exists, and report a missing one as `STORE_INVALID`.
- **Acceptance:** a test migrating a hand-built version-1 fixture through a test-only version 2; a test with a dropped
  table.

#### M6: Run records have no version and are checked differently in each place they're stored (`agent-reported`)
- **✅ FIXED 2026-12-22:** one form of stored run (`stored-run.ts`), with capped error texts and one loose check for reading (`2994200`).
- **Where:** `store/file-history.ts:25-29`, `packages/store-sqlite/src/history.ts:50`, `store/stored-task.ts:48-58`,
  `run/types.ts:34-63`.
- **Scenario:** history returns any shape unchecked; the same record inside task state is fatal to the entry (H5); one
  corrupt SQLite row makes every `history()` page covering it throw. Full stack traces (with absolute paths) are
  stored in four places.
- **Suggested fix:** one lenient run-record reader shared by the stores (skip a row that isn't a record); write down
  that run records only gain fields; cap the stored stack length.
- **Acceptance:** a corrupt SQLite row and a corrupt history line are skipped, and paging still works.

#### M7: A short write can replace `state.json` with a truncated file (`agent-reported`, by reading)
- **✅ FIXED 2026-12-22:** whole files are written with `writeFileSync`, which completes short writes (`89599f9`).
- **Where:** `store/file-io.ts:161` (`writeSync` return value ignored), `:156-175`.
- **Scenario:** a nearly full disk (or a RAM disk): `writeSync` writes part of the text without an error, the partial
  temp file is renamed over a good `state.json`, and the next start fails with `STORE_INVALID`. A failure before the
  rename also leaves the temp file behind.
- **Suggested fix:** write until every byte is written (`writeFileSync` on the descriptor); remove the temp file on
  any failure before the rename.
- **Acceptance:** an injected short write leaves the old file untouched; a failing fsync leaves no temp file.

#### M8: Stale-temp cleanup can delete another process's temp file and fail a claim after the lease is written (`agent-reported`)
- **✅ FIXED 2026-12-22:** cleanup runs only inside the claim lock, and its failures are ignored (`89599f9`).
- **Where:** `store/file-store.ts:88-91`, `store/file-io.ts:25, 207-211`.
- **Suggested fix:** cleanup is best effort, deletes only temp files older than a few minutes, and runs after the
  claim has fully succeeded.
- **Acceptance:** a locked temp file doesn't fail a claim; a fresh temp file from another process survives it.

### 🟡 LOW

- **L1 (`agent-reported`):** an empty or corrupt `lease.json` blocks `start()` with advice to "restore it from a
  backup"; the lease is disposable, so say "delete lease.json". The symlink refusal gives the same wrong advice
  (`store/file-lease.ts:23-30`, `store/file-io.ts:42-47, 79`).
  **✅ FIXED 2026-12-22:** the message says to delete `lease.json` (`2994200`), and for a symlink to delete the link.
- **L2 (`agent-reported`):** a reader's `FileHistory.list()` reloads only when the file size changes; use the file mark
  (`store/file-history.ts:117`).
  **✅ FIXED 2026-12-22:** history reloads on the file mark (`89599f9`).
- **L3 (`agent-reported`, reproduced):** a final save that fails all its tries is silent: the only report says
  "retrying", and nothing retries (`scheduler/state-saver.ts:92-97`).
  **✅ FIXED 2026-12-22:** a final save that fails every try is reported, with since when changes are lost.
- **L4 (`agent-reported`):** a custom async store whose `saveTasks` never resolves makes `stop()` hang for good; bound
  the final save (`state-saver.ts:70-97`).
  **✅ FIXED 2026-12-22:** the final save, the release and a claim being cancelled all have a time limit.
- **L5 (`agent-reported`, reproduced):** a task added and removed before `start()` has its stored state deleted, while
  the start report says it is kept (`scheduler/persistence.ts:44-70`).
  **✅ FIXED 2026-12-22:** a task removed before the store is claimed keeps its entry; regression test.
- **L6 (`agent-reported`):** the fence clock starts when `claim` returns, not at the claim's `now`, so a slow claim
  eats into the safety margin (`lease-keeper.ts:~90`).
  **✅ FIXED 2026-12-22:** the lease counts from the claim's request (`a40fe1b`).
- **L7 (`agent-reported`, measured):** in a shared SQLite database, another connection's write blocks each store call
  for about 0.35 s, and a failed `recordRun` loses that record. Document it; consider backing off history writes.
  **✅ FIXED 2026-12-22:** documented in the store-sqlite README. No backing off: a history record that fails is lost and reported.
- **L8 (`agent-reported`):** `SqliteStore.saveTasks` with state that can't be serialized throws a raw `TypeError`.
  **✅ FIXED 2026-12-22:** `INVALID_ARGUMENT` naming the task, in every bundled store.
- **L9 (`agent-reported`):** `history({ tasks })` with more than about 32,000 names fails with "too many SQL variables".
  **✅ FIXED 2026-12-22:** more than 500 names go in as one JSON array, which has no limit and still uses the index.
- **L10 (`agent-reported`, reproduced):** a script that exits without `stop()` leaves the lease (the next run waits 30
  s); a failed save's retry timer doesn't keep Node alive. Docs say "always call `stop()`".
  **✅ FIXED 2026-12-22:** the docs say to always call `stop()`, also in scripts.
- **L11 (`agent-reported`):** the shutdown snippet in the docs handles only SIGTERM (Ctrl+C is SIGINT, and Windows never
  sends SIGTERM), a second signal kills the process mid-stop, and it exits 0 when `stop()` rejects.
  **✅ FIXED 2026-12-22:** the snippet handles SIGINT and SIGTERM, survives a second signal and exits with 1 on failure, in all three places.
- **L12 (`agent-reported`, unverified):** a directory fsync that a file system doesn't support (`EINVAL`) would fail
  every flushed save; ignore those codes for the directory only (`store/file-io.ts:223`).
  **✅ FIXED 2026-12-22:** `EINVAL` and `ENOTSUP` are ignored for the directory (`89599f9`).
- **L13 (`agent-reported`):** stored-format details that docs already promise: editing `state.json` by hand, `DELETE
  FROM task_scheduler_tasks`, the table names. Decide which are contracts. Also: the SQLite column `trigger` is an SQL
  keyword; `lease.json`'s `claimedAt` is never read.
  **✅ FIXED 2026-12-22:** decided: one documented reset per store, everything else internal (`2994200`). `trigger` and `claimedAt` stay as they are.
- **L14 (`agent-reported`):** docs gaps: `FileStore` needs a local disk (no NFS/SMB); macOS `fsync` doesn't flush the
  disk cache; Docker's default 10 s stop timeout versus `gracePeriod`; a root-owned volume's `EACCES` could suggest
  `chown`; `createId` must stay unique across restarts.
  **✅ FIXED 2026-12-22:** documented in `persistence.md`, except the macOS point, which was wrong for `FileStore`: Node's `fsync` does a full
  flush there (`F_FULLFSYNC`). It holds for SQLite, so it is in the store-sqlite README.

### ℹ️ INFO

- Lowering `historyLimit` trims a task's history only at its next recorded run; `historyLimit: 0` never trims.
- `SqliteStore` on `':memory:'` loses everything at `close()`.
- `FileStore` rewrites the whole `state.json` on each save: fine for hundreds of tasks.
- A catch-up run cut short by an ordinary stop counts as tried (as designed and documented).
- The lease rules exist twice (core and store-sqlite), kept in step by `storeContract` (a decision in the Phase 3 plan).

## Top 8 to fix first

All fixed by the [persistence hardening plan](../../plans/202612/plan_20261221_persistence-hardening.md).

1. H1: claims serialised in `FileStore`.
2. H3 + M1 + M2: the lease keeper renews before it fences, before a run starts after a stall, and after a clock step.
3. H2: Windows retries for rename and unlink.
4. H4: a stable trigger key with its own version.
5. H5 + M6: stored state and run records that survive older and newer versions.
6. M4 + M5: versions on `lease.json` and history lines; the SQLite migration path.
7. M3: no history writes after the lease is lost.
8. M7 + M8: short writes and temp-file cleanup.

## Systemic patterns

- **P1, check-then-write across processes in `FileStore`:** H1, M3, M8 and L5's cousin all come from reading a file,
  deciding, then writing, with another process free to act in between. The cache (`file-cache.ts`) makes it worse by
  trusting a mark it took after the write. Pattern to copy: SQLite's "check and write in one transaction"; for files,
  a short claim lock plus verifying what was written.
- **P2, elapsed wall-clock time treated as proof of lost ownership:** H3, M1, M2. The keeper should ask the store,
  which knows whether anyone took over, and use elapsed time only to decide when to ask.
- **P3, stored formats defined by internal shapes:** H4, H5, M4, M6. The format should be written down and pinned by
  golden tests, with the reader keeping what it doesn't understand.
