# Changelog

## 0.1.0 (unreleased)

First release of the TypeScript rewrite.

### Added

**Scheduler:**
- `createScheduler()`: independent instances (no singleton).
- Chainable `add()`, `start()`, `stop()` with a grace period, `get()`, `list()`, `history()`, typed `on()` events, and `Symbol.asyncDispose`.

**Schedules:**
- `every` (fixed delay; durations like `'5m'`, `'1h30m'`).
- Cron-like `days/hours/minutes/seconds` with lists, ranges and steps.
- `between` (random time in a daily window).
- `at` (one-off).

**Tasks:**
- Dependent tasks with `after`. They receive the parent's result as `ctx.input`, the full chain as `ctx.chain`, and the run details as `ctx.run`.
- Per-task `timeout` with an `AbortSignal` (`ctx.signal`); the scheduler stopping also aborts it.

**Supporting APIs:**
- Structured logging via a per-scheduler `Logger` (`consoleLogger`, `silentLogger`).
- Run history via a pluggable `Store` (default `MemoryStore`).
- `nextRun()` and `parseSchedule()` for previewing and validating schedules.
- `/testing` subpath: `createFakeClock()` and `seededRandom()`.

### Fixed (compared with the previous JavaScript scheduler)

**Freezes:**
- A `timeBetween` window that already passed today no longer loops forever.
- The same applies on the last day of a month.
- Short day names (`Mon,Wed`) and unreadable field values no longer cause an infinite loop.
- `days` given as an array is honoured.

**Retries and timers:**
- A run-on-start task that throws is no longer re-run in a tight loop.
- Delays longer than 24.8 days no longer fire immediately.

**Dependencies:**
- A dependent task can no longer also run at startup.
- Dependency loops are rejected.

**Behaviour:**
- Missing finer cron fields default to 0 (`{ hours: 10 }` runs once, not every second for an hour).
- Returned and thrown errors are both reported as failures.
