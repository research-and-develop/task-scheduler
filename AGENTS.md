# task-scheduler: agent instructions

A **zero-dependency task scheduler for Node.js**, written in TypeScript and published to npm as
`@research-and-develop/task-scheduler`. An npm-workspaces monorepo: `packages/core` is the scheduler,
`packages/store-sqlite` a SQLite state store; web and cli packages are planned (roadmap in [`README.md`](README.md)).
TypeScript 7 (`tsc -b`), Vitest 5, ESM only, Node 24 (`.nvmrc`; consumers need 24 or newer).

This file holds only what every task needs. The detail is in `docs/`.

## Finding things

- Search first, then read only the lines you need. For a long doc, list its headings (`grep -n '^#'`) and read one section.
- Which file does what: [`docs/development/code-map.md`](docs/development/code-map.md). User docs:
  [`packages/core/README.md`](packages/core/README.md) and [`docs/core/`](docs/core/).
- Why something is the way it is: the plan that built it, in [`docs/plans/`](docs/README.md#plans).

## Read before you act

**Before an action in this table, open what it names, every time, even for a small change.** Its rules are not
repeated here. Already read it in this session? No need to read it again.

| Before you… | Read |
|---|---|
| write or change a test | [`testing`](docs/development/testing.md#writing-tests) |
| add or change a guard test | [`testing`](docs/development/testing.md#guard-tests) |
| add or rename a file, function, type, event or option | [`conventions`](docs/development/conventions.md#naming) |
| change a public export, option, type, event or error code | [`conventions`](docs/development/conventions.md#public-api) |
| throw a new error or add an error code | [`conventions`](docs/development/conventions.md#errors) |
| make a user-visible change (docs, README, CHANGELOG) | [`docs/README`](docs/README.md#writing-docs) |
| add a package, a dependency, or a new kind of file | [`workspace`](docs/development/workspace.md) |
| change the `Store` interface, `FileStore` or `SqliteStore` | [`persistence`](docs/core/persistence.md); [`store-sqlite`](packages/store-sqlite/README.md) |
| add or change an example | [`examples`](examples/README.md) |
| bump a version, prepare a release, or touch `release.yml` | [`releasing`](docs/release/releasing.md) |
| write or update a plan, an audit or a reference doc | skills `wiki-plan`, `wiki-audit`, `wiki-doc`; [`docs/README`](docs/README.md) |
| add or change a project skill | [`docs/README`](docs/README.md#skills): edit `.agents/skills/` only |

## Layout

```
packages/core/src/      index.ts (the public API) and areas, top to bottom: scheduler/ · run/ task/ execute/
                        events/ store/ · schedule/ log/ · time/ util/ errors.ts
packages/core/test/     mirrors src/; helpers/ (fake-clock scheduler, local() dates); regressions.test.ts
packages/store-sqlite/  SqliteStore on node:sqlite; its tests run core from source
scripts/                guards/ (repo rules as tests), check-packages, smoke-test, run-examples, release-notes
docs/  examples/  .agents/skills/
```

## Commands

```sh
npm run build          # tsc -b
npm run typecheck      # repo scripts + every package's src and tests (incl. test/types/*.types.ts)
npm test               # all Vitest projects: core (UTC), DST zones, store-sqlite, guards
npm run check          # build + typecheck + test + check:packages: run before every commit
npm run smoke          # after build; needs `npm run`, not plain node (uses npm_execpath)
npm run examples       # after build; runs examples/*/main.ts
```

## Design rules

Non-negotiable: they are why the old scheduler's hangs and crashes can't come back.

1. **Schedule maths is pure.** `nextRunAt(schedule, cursor, env)` works on epoch-ms numbers and frozen inputs, never
   mutates, never reads the real clock. `Date` appears only at API edges. Guard: `real-time.test.ts`.
2. **All wall-clock arithmetic goes through `time/calendar.ts`.** Step dates with `addDays`; never `setDate()` on an
   instant from another month.
3. **Parse, don't validate.** Input becomes a frozen canonical value in exactly one place (`parseSchedule`,
   `normalizeTask`, `parseDuration`), which throws `ScheduleError` (with a `path`) or `TaskSchedulerError`. Code
   downstream never re-checks or coerces raw input.
4. **Every search is bounded:** an iteration or horizon cap ending in an error (`NO_NEXT_RUN`), never `while (true)`.
   `nextRunAt` asserts its result is after the cursor. Guard: `bounded-loops.test.ts`.
5. **Time comes from the injected `Clock`, and only `scheduler/planner.ts` arms run timers.** Nothing else calls
   `setTimeout` (`time/long-timer.ts` excepted); timeouts use `clock.setTimer`, not `AbortSignal.timeout`.
   Guard: `real-time.test.ts`.
6. **Runs never throw.** `run/run-task.ts` turns every ending into a finished `RunRecord`. Listener, logger and store
   failures go to `scheduler:error` and never stop scheduling.
7. **No module-level state:** no singletons, no global logger; everything hangs off one scheduler.
   Guard: `module-state.test.ts`.
8. **Nothing is declared before it works.** No option, type field, event or error code until it is implemented and tested.
9. **Small, single-purpose modules that import downward** (the layers in [Layout](#layout); `run`, `task`,
   `execute`, `events` and `store` share types with each other; `util` and `log` import nothing). 250 lines for sources and scripts, 400 for tests. Guards: `import-layers.test.ts`, `file-size.test.ts`.

## Rules that always apply

- **No third-party runtime dependencies, in any package;** built-ins with the `node:` prefix. Companion packages
  import core only through its public entry points. Never top-level `await` in a published package.
- **There is no linter: repo rules are guard tests** in `scripts/guards/`. A new rule is a new guard.
- **`.gitignore` is an allowlist.** A new kind of file needs a `!` line; check `git status` after adding files.
- **A user-visible change updates the package README, its `CHANGELOG.md` (under "unreleased") and the matching
  `docs/core/` page in the same commit.** Tick the plan's checklist in the same commit as the code.
- **Every bug fix adds a named test** (`test/scheduler/regressions.test.ts` or next to its module).
- **Commit and push only when asked;** run `npm run check` first. Conventional Commits with the package as scope.
- **Publishing is the maintainer's.** Never run `npm publish` or push a release tag; prepare the release commit and
  hand over. Publish only from a green CI build, after confirming.
- **Never name the projects that use this library** in code, docs or commits: it is an independent project.
