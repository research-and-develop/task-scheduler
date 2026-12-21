# Examples

Small programs that use the packages the way a consumer would: they import from `@research-and-develop/task-scheduler`,
which resolves to the built workspace package.

| Example | Shows |
|---|---|
| [`core-quick-start`](core-quick-start/main.ts) | An `every` schedule, `runOnStart`, a dependent task, events, history |
| [`core-control`](core-control/main.ts) | A short tour: cron strings, retries, fan-in (`after: [...]`), `trigger()`, `pauseGroup()`, `maxConcurrent`, previews |
| [`core-schedules`](core-schedules/main.ts) | Every schedule form (`at`, `every`, cron-like fields, `daysOfMonth`/`months`, cron strings and macros, `between` windows), `nextRun`/`nextRuns`, `describeSchedule`, `parseSchedule`, `ScheduleError` |
| [`core-chains`](core-chains/main.ts) | `after` one task and fan-in `after: [...]`, `ctx.input`, `ctx.chain`, `args`, joins, `parent-failed` skips, `UNKNOWN_PARENT` and `DEPENDENCY_CYCLE` |
| [`core-retries-and-timeouts`](core-retries-and-timeouts/main.ts) | Outcomes (throw, returned Error, `TaskFailure` exit codes), `timeout` with `ctx.signal`, `retry` backoff/`maxDelay`/`jitter`, `run:retrying`, `cancel(runId)`, `history()` filters |
| [`core-overlap-and-concurrency`](core-overlap-and-concurrency/main.ts) | `overlap: 'skip' \| 'queue' \| 'allow'`, `queue-full`, `run:skipped`, `maxConcurrent` and the `queued` status |
| [`core-runtime-control`](core-runtime-control/main.ts) | `pause`/`resume`, `pauseGroup`/`resumeGroup`, `trigger` on a paused task, `remove` and `HAS_DEPENDENTS`, `add` while running, `stop({ gracePeriod })`, `state` |
| [`core-observability`](core-observability/main.ts) | A custom `Logger` (routing on `meta`), `consoleLogger`, `ctx.log`, every event, `scheduler:error`, a custom `Store` over `MemoryStore`, `createId`, snapshots, `await using` |
| [`core-failures`](core-failures/main.ts) | `defineTask` and typed `ctx.input`, a `when: 'failed'` handler, `TaskFailure` with `retryable: false`, `pauseAfterFailures`, the snapshot's `pause` and `lastFailure`, `update()`, `resume()`, `settled()`, `describeTrigger`, paging `history()` |
| [`core-persistence`](core-persistence/main.ts) | `FileStore`: counts and history across a restart, a missed window made up with `catchUp: 'once'` and `catchUpWithin`, missed `every` runs reported |
| [`store-sqlite`](store-sqlite/main.ts) | `SqliteStore` in an application's own database (`shared: true`): `times` counted across a restart, `close()`, reading the tables from another connection |
| [`core-testing`](core-testing/main.ts) | `createFakeClock` and `seededRandom` from `/testing`: a simulated week of cron, window, `every` and dependent tasks in milliseconds |

```sh
npm run build
node examples/core-control/main.ts   # Node 24+ runs TypeScript directly
npm run examples                     # runs them all, as CI does
```

**How CI keeps them working:**
- `npm run typecheck` type-checks every example against the built package.
- `npm run examples` runs each one and fails on a non-zero exit. Examples assert what they demonstrate.

**To add an example:** create `examples/<area>-<name>/main.ts` and add a row here. Keep it short, assert what it shows, and
finish within a few seconds. Use the fake clock from `/testing` when the example needs hours or days to pass.
