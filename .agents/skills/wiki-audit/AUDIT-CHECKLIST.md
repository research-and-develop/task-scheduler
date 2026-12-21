# Master audit checklist: task-scheduler

The category catalog the `wiki-audit` skill draws from. Pull the categories the audit's scope maps to (the table in
`SKILL.md`); a `full` audit covers all 12. For each category, report a finding or an explicit "checked, nothing
notable".

## Reporting shape (per finding)

1. **Title**: one line.
2. **Severity**: Critical / High / Medium / Low / Info, with one sentence on impact and likelihood.
3. **Location**: file path(s), function or line.
4. **What's wrong**: the concrete defect, not a category.
5. **Why it matters**: a realistic failure scenario, ideally as a sequence of events (timer, run, stop, save).
6. **Fix**: specific remediation, with a snippet where possible.
7. **Confidence**: High / Medium / Low, and what would raise it.

End with a prioritised summary, the top items to fix first, any **systemic patterns**, and anything you could not
inspect.

## This repo's context (baseline: verify, don't assume)

- **Shape:** an in-process scheduler library. Zero runtime dependencies, ESM only, Node 24. `core` is the scheduler
  and `FileStore`; `store-sqlite` adds `SqliteStore` on `node:sqlite`.
- **Time:** an injected `Clock`; only `scheduler/planner.ts` arms run timers; long delays go through
  `time/long-timer.ts`. Schedule maths is pure and works on epoch ms; wall-clock steps go through `time/calendar.ts`.
- **Runs:** `run/run-task.ts` turns every ending into a `RunRecord`; `scheduler/sequence.ts` (`endSequence`) is the one
  place a run request ends. Listener, logger and store failures go to `scheduler:error`.
- **Persistence:** one scheduler per store, by lease: renewed every 10 s, expires after 30 s, and a holder with no
  successful renewal for 20 s fences itself. `FileStore` writes atomically (temp file, fsync, rename) and checks an
  epoch; `SqliteStore` checks the lease in the same transaction as each write.
- **Threat model:** task code and the application are trusted. In scope: bugs, races, crashes, restarts, clock
  changes, a second scheduler on the same store, corrupt or foreign state files, and input that a user can get wrong.
- The design rules in `AGENTS.md` are the house patterns: check each one still holds on the audited surface.

---

## 1. Schedule maths & time

- `nextRunAt` is pure, bounded and returns a time after the cursor; no `while (true)`.
- DST gaps and overlaps (New York, Sydney, Lord Howe's 30-minute shift, Kolkata with none), month ends, leap days,
  `nth` weekdays, last-day-of-month, windows across midnight.
- Parsing: every input form reaches one canonical frozen value; errors carry a `path` and quote the bad value.
- `from` / `until` / `times` limits; a schedule that can never run fails at `add()`, not later.

## 2. Timers & the clock

- Only the planner arms run timers; delays beyond the 32-bit timer limit; timers cleaned up on stop and remove.
- A clock that jumps (sleep, NTP): runs not doubled or lost.
- The fake clock: `flush()` settles async work; nothing depends on real time in tests.

## 3. Runs & execution

- Every ending (return, throw, returned Error, timeout, stop, cancel) becomes one finished record.
- Timeouts and `ctx.signal`: an action that ignores the signal; work after the timeout.
- Retries: backoff, jitter, `maxDelay`, non-retryable failures; no retry after stop.
- Overlap (`skip`, `queue`, `allow`), `maxConcurrent` slots, queue limits, the runaway guard.

## 4. Task lifecycle & control

- `add`, `update`, `remove`, `pause`, `resume`, `trigger`, `cancel`, groups, while runs are in flight.
- Dependents: `after`, fan-in joins, `when`, `parent-failed` skips, cycles refused.
- `endSequence` ordering: history, events, dependents, `pauseAfterFailures`, `settled()`.
- `stop({ gracePeriod })`: in-flight runs, pending timers, a stop during start.

## 5. Persistence & leases

- Claim, renew, fence, release: a second scheduler, an expired lease, a holder that comes back after being taken over.
- Save and restore: what is kept, saves batched and diffed (one in flight), failed saves retried, the final save at
  stop, entries a newer version wrote left alone.
- Catch-up after downtime (`catchUp`, `catchUpWithin`), `every` countdowns, open occurrences after a crash.
- Stored state from an older version, or unreadable: only that task resets, and it is reported.

## 6. Stores

- `FileStore`: atomic writes, fsync of file and directory, torn history tails, compaction, symlinks, permissions,
  Windows rename and locking.
- `SqliteStore`: every check-then-write in one `BEGIN IMMEDIATE`, busy and locked errors, schema versions, a shared
  database with an application's tables, WAL and `synchronous` settings.
- History: limits, cursors, filters; `MemoryStore` and both file stores agree (`storeContract`).

## 7. Events, logging & errors

- A listener or logger that throws never stops scheduling; it reaches `scheduler:error` once.
- Error codes: each in `ErrorCode`, documented, produced by a test; messages say what to do.
- Log entries carry the meta a consumer routes on; nothing logs secrets from task inputs.

## 8. Public API & types

- Only `index.ts` and `testing.ts` exports are public; nothing declared before it works (rule 8).
- Types match runtime behaviour (`test/types/*.types.ts`); misuse fails to compile.
- Breaking changes are marked (`!`, `BREAKING CHANGE:`) and in the CHANGELOG; 0.x semver.

## 9. Process & platform

- Windows first: paths, file locking, rename over an open file, CRLF.
- Signals and shutdown: `stop()` within a container's stop timeout; timers `unref`'d where they must not keep Node alive.
- Blocking the event loop: synchronous fs and SQLite calls, busy timeouts, large history.

## 10. Tests & guards

- Risky areas above are covered, with the fake clock and the DST projects, and each fixed bug has a named regression test.
- Guards still catch what they claim (try to defeat each one mentally); allowlists are current.
- No skipped tests; nothing that can hang the run.

## 11. Packaging & release

- Zero third-party runtime dependencies; `node:` imports; import direction between packages.
- `exports` targets exist; `require()` of the ESM output works; no top-level `await`.
- Peer-dependency ranges; the release workflow, tags and provenance; first versions published by hand.

## 12. Docs & examples

- READMEs, `docs/core/` and CHANGELOGs match the code; package READMEs link with absolute URLs.
- Every example runs, asserts what it shows, and is listed in `examples/README.md`.
