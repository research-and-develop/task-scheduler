# Code map

Where things live, one level below the outline in [`AGENTS.md`](../../AGENTS.md#layout). Search first, then open
only the file you need.

| Path | What |
|---|---|
| `packages/core/src/index.ts` | The public API. Anything not exported here (or from `testing.ts`) is internal. |
| `packages/core/src/<area>/` | `time/`, `schedule/`, `task/`, `run/`, `execute/`, `scheduler/`, `events/`, `log/`, `store/`, `util/` |
| `packages/core/src/scheduler/` | `create-scheduler` (composition root), `api` (the `Scheduler` methods), `planner` (timers), `dispatcher` (overlap, slots, starting attempts), `dispatch-ends` (skips, dropped runs, the runaway guard), `run-guards` (runaway guard, skip messages), `settle` (after an attempt: history, retry or end), `sequence` (`endSequence`: the one place a run request ends), `children` (dependents, `when` and joins), `controls` + `pause` (trigger/pause/remove/cancel), `runtime` + `registry` (per-task state; the durable part is `task/task-state.ts`), `persistence` (claim, restore, save, stop with a state store) with `lease-keeper` (claiming, releasing) + `lease-renewal` (renewing, when the lease is lost, the gate for late runs), `settles-within` (time limits for a store that hangs), `state-saver` and `restore`, `catch-up` (activating a task: missed runs, startup run, planning), `open-occurrences` (runs a stop or crash cut short) |
| `packages/core/src/task/trigger-key/` | The stored keys that tell whether a task's trigger changed, one file per released key version |
| `packages/core/src/store/` | `store` (the `Store` interface), `memory-store` + `run-index` (history and cursors), `memory-state-store` (for tests), `file-store` with `file-claim` (the claim steps) + `claim-lock`, `file-lease`, `file-state`, `file-history`, `file-cache`, and the file operations `file-io` (reading), `file-write` and `fs-retry` (busy files on Windows), `stored-task` + `stored-task-read` (the versioned state form: writing, lenient reading), `stored-run` (run records as stored), `encode-state`, `lease` (lease rules), `contract/` (`storeContract`) |
| `packages/store-sqlite/` | `SqliteStore` on `node:sqlite`: `sqlite-store`, `schema` (opening, pragmas, version checks, shared databases), `migrations` (the tables, and how a released schema changes), `history`, `lease`, `errors`. Its tests run core from source (Vitest alias). |
| `packages/core/test/` | Mirrors `src/`. `helpers/` holds the fake-clock scheduler, `local()` dates and the property sweep. |
| `packages/core/test/scheduler/regressions.test.ts` | One named test per bug ever fixed |
| `scripts/guards/` | Guard tests: repo rules as tests (see [testing](testing.md#guard-tests)) |
| `scripts/check-packages.ts` | Repo rules: zero third-party dependencies, import boundaries, `exports` targets |
| `scripts/smoke-test.ts` | Packs core and store-sqlite, installs them in a temp project, then imports, requires, type-checks them and restarts across two processes |
| `scripts/run-examples.ts` | Runs every `examples/<name>/main.ts` against the built packages |
| `scripts/release-notes.ts` | Prints a version's section of a package's changelog, for its GitHub release |
| `.github/workflows/` | `ci.yml` (every push and PR), `release.yml` (publishes a package and creates its GitHub release when a `<folder>-v<version>` tag is pushed) |
| `.agents/skills/` | Project skills (`wiki-plan`, `wiki-audit`, `wiki-doc`); `.claude/skills/` holds stubs that point at them |
| `docs/` | Topic docs (`docs/core/`, `docs/development/`, `docs/release/`), plans and audits. Conventions in [`docs/README.md`](../README.md). |
| `examples/` | Runnable samples, type-checked and run in CI |
| `vitest.config.ts` | The `core` project (TZ=UTC), one DST project per time zone, `store-sqlite` (core aliased to its sources) and `guards` |
