# task-scheduler: agent instructions

A **zero-dependency task scheduler for Node.js**, written in TypeScript and published to npm as
`@research-and-develop/task-scheduler`. It's an npm-workspaces monorepo: `packages/core` is the scheduler,
`packages/store-sqlite` is a SQLite state store, and more companion packages (web, cli) are planned. The roadmap is in [`README.md`](README.md).
User docs and the migration guide from the old JS scheduler are in [`packages/core/README.md`](packages/core/README.md).

**Stack:**
- TypeScript 7 (`tsc -b`, project references)
- Vitest 5
- Node 24 for development (`.nvmrc`); consumers need Node 24 or newer
- ESM-only packages

## Where to look

| Path | What |
|---|---|
| `packages/core/src/index.ts` | The public API. Anything not exported here (or from `testing.ts`) is internal. |
| `packages/core/src/<area>/` | `time/`, `schedule/`, `task/`, `run/`, `execute/`, `scheduler/`, `events/`, `log/`, `store/`, `util/` |
| `packages/core/src/scheduler/` | `create-scheduler` (composition root), `api` (the `Scheduler` methods), `planner` (timers), `dispatcher` (overlap, slots, starting attempts), `dispatch-ends` (skips, dropped runs, the runaway guard), `run-guards` (runaway guard, skip messages), `settle` (after an attempt: history, retry or end), `sequence` (`endSequence`: the one place a run request ends), `children` (dependents, `when` and joins), `controls` + `pause` (trigger/pause/remove/cancel), `runtime` + `registry` (per-task state; the durable part is `task/task-state.ts`), `persistence` (claim, restore, save, stop with a state store) with `lease-keeper`, `state-saver` and `restore`, `catch-up` (activating a task: missed runs, startup run, planning), `open-occurrences` (runs a stop or crash cut short) |
| `packages/core/src/store/` | `store` (the `Store` interface), `memory-store` + `run-index` (history and cursors), `memory-state-store` (for tests), `file-store` with `file-io`, `file-lease`, `file-state`, `file-history`, `file-cache`, `stored-task` (the versioned state form), `lease` (lease rules), `contract/` (`storeContract`) |
| `packages/store-sqlite/` | `SqliteStore` on `node:sqlite`: `sqlite-store`, `schema` (pragmas, versions), `history`, `lease`, `errors`. Its tests run core from source (Vitest alias). |
| `packages/core/test/` | Mirrors `src/`. `helpers/` holds the fake-clock scheduler, `local()` dates and the property sweep. |
| `packages/core/test/scheduler/regressions.test.ts` | One named test per bug ever fixed |
| `scripts/guards/` | Guard tests: repo rules as tests (see *The suite is the linter*) |
| `scripts/check-packages.ts` | Repo rules: zero third-party dependencies, import boundaries, `exports` targets |
| `scripts/smoke-test.ts` | Packs core, installs it in a temp project, then imports, requires and type-checks it |
| `scripts/run-examples.ts` | Runs every `examples/<name>/main.ts` against the built packages |
| `.github/workflows/` | `ci.yml` (every push and PR), `release.yml` (publishes a package when a `<folder>-v<version>` tag is pushed) |
| `docs/` | Topic docs (`docs/core/`), plans and audits. Conventions in `docs/README.md`. |
| `examples/` | Runnable samples, type-checked and run in CI |
| `vitest.config.ts` | The `core` project (TZ=UTC), one DST project per time zone, and `store-sqlite` (core aliased to its sources) |

## Commands

```sh
npm run build          # tsc -b
npm run typecheck      # repo scripts + every package's src and tests (incl. test/types/*.types.ts)
npm test               # all Vitest projects: core (UTC), DST zones, store-sqlite, guards
npm run check:packages # after build
npm run smoke          # after build; needs `npm run`, not plain node (uses npm_execpath)
npm run examples       # after build; runs examples/*/main.ts
npm run check          # build + typecheck + test + check:packages: run before every commit
```

## Workspace rules

- **No third-party runtime dependencies, in any package.** Use Node built-ins only: `node:http`, `node:sqlite`,
  `util.parseArgs`, `worker_threads`, `child_process`. Dev tools go in the root `devDependencies` only.
- **Import built-ins with the `node:` prefix** (`node:crypto`, not `crypto`). `check:packages` fails otherwise.
- **Import direction:**
  - `core` imports only `node:*`.
  - `store-sqlite` and `web` may import `core`, as a peer dependency.
  - `cli` may import `core`, `web` and `store-sqlite`.
  - Nothing imports `cli`, and `web` and `store-sqlite` never import each other.
- **List workspaces explicitly in dependency order** in the root `package.json`, never as a glob: npm runs a glob alphabetically.
- **Adding a package:**
  1. Create `packages/<name>/` with `package.json`, `tsconfig.json` and `tsconfig.test.json`.
  2. Add it to `workspaces`.
  3. Add a reference in the root `tsconfig.json`.
  4. Add a project in `vitest.config.ts`.
  5. Add an entry in `ALLOWED_IMPORTS` in `scripts/check-packages.ts`.
- **`.gitignore` is an allowlist.** The `packages/*` patterns cover `src`, `test`, configs and docs. Any other new kind of file
  needs its own `!` line, or git silently ignores it. Check with `git status` after adding files.
- **Never use top-level `await` in a published package.** It breaks `require()` of our ESM output.

## Design rules (non-negotiable)

These rules are why the old scheduler's hangs and crashes can't come back. Keep them.

1. **Schedule maths is pure.** `nextRunAt(schedule, cursor, env)` works on epoch-ms numbers and frozen inputs,
   never mutates anything, and never reads the real clock. `Date` objects appear only at API edges.
   Guard: `scripts/guards/real-time.test.ts`.
2. **All wall-clock arithmetic goes through `time/calendar.ts`.** Step dates with `addDays`, and never call `setDate()` on
   an instant from another month.
3. **Parse, don't validate.** User input becomes a canonical, frozen value in exactly one place
   (`parseSchedule`, `normalizeTask`, `parseDuration`). That place throws a `ScheduleError` (with a `path`) or a
   `TaskSchedulerError`. Code downstream never re-checks or coerces raw input.
4. **Every search is bounded.** Loops that look for a time have an iteration or horizon cap and end with an error
   (`NO_NEXT_RUN`), never `while (true)`. `nextRunAt` asserts its result is after the cursor.
   Guard: `scripts/guards/bounded-loops.test.ts`.
5. **Time comes from the injected `Clock`, and only `scheduler/planner.ts` arms run timers** (schedule and retry timers). Nothing else calls `setTimeout`
   (`time/long-timer.ts` excepted). Timeouts use `clock.setTimer`, not `AbortSignal.timeout`.
   Guard: `scripts/guards/real-time.test.ts`.
6. **Runs never throw.** `run/run-task.ts` turns every ending (return, throw, returned Error, timeout, stop) into a
   finished `RunRecord`. Event listeners, the logger and the store can fail; that goes to `scheduler:error`
   and never stops scheduling.
7. **No module-level state.** No singletons and no global logger: everything hangs off one scheduler instance.
   Guard: `scripts/guards/module-state.test.ts`.
8. **Nothing is declared before it works.** Don't add an option, type field, event or error code until a phase implements
   it and it has tests.
9. **Small, single-purpose modules.** A file does one thing. If two areas need something, move it to the lower one.
   Areas import downward only:
   - `scheduler` (top)
   - `run`, `task`, `execute`, `events`, `store`, which share types with each other
   - `schedule`, `log`
   - `time`, `util`, `errors.ts` (bottom; `util` and `log` import nothing)

   Files stay small: 250 lines for package sources and scripts, 400 for tests.
   Guards: `scripts/guards/import-layers.test.ts`, `scripts/guards/file-size.test.ts`.

## The suite is the linter

There is no eslint. Repo rules are **guard tests** in `scripts/guards/`, run by `npm test` as the `guards` Vitest
project (alone: `npx vitest run --project guards`). Need a new rule? **Add a guard test, not a linter.**

| Guard | Enforces |
|---|---|
| `real-time.test.ts` | `Date.now()`, `new Date()`, `Math.random()`, timers and `AbortSignal.timeout` only in their home module (rules 1, 5) |
| `bounded-loops.test.ts` | no loop without a condition (rule 4) |
| `module-state.test.ts` | no top-level `let`/`var` in package sources (rule 7) |
| `import-layers.test.ts` | core areas import downward only; a new area must be given a layer (rule 9) |
| `file-size.test.ts` | 250 lines for sources and scripts, 400 for tests (rule 9) |
| `house-syntax.test.ts` | no `enum`, `namespace` or `private`/`protected`/`public` modifiers |
| `package-imports.test.ts` | packages other than core import only `node:*`, their own files and core's public entry points |
| `no-skipped-tests.test.ts` | no `.skip`, `.only`, `.todo`, `.fails`, `xit`/`fit` |

How to write one:
- **Read files through `readSources`** from `scripts/guards/lib/source.ts`, never a private directory walk.
- **Run code through `stripComments` first** (`{ blank: true }` to also blank strings, templates and regexes), or a
  comment naming the banned thing flags itself. Report positions with `findAll` / `describeMatches` (`path:line`).
- **Assert the guard scanned something**, so a broken file walk can't pass vacuously, and **test its own pattern** on a
  bad and a good sample.
- **Allowlists name each allowed file and why**, and fail when an entry is no longer needed.
- **The failure message says what to use instead.**
- **A design rule that has a guard names it** (`Guard: …`).

## Naming conventions

| Thing | Convention | Example |
|---|---|---|
| Files and folders | kebab-case, one responsibility per file, folders by area | `schedule/next-cron.ts`, `scheduler/create-scheduler.ts` |
| Tests | Same path as the source under `test/`. `*.test.ts`; DST tests `*.dst.test.ts`; type assertions `test/types/*.types.ts`; helpers `test/helpers/` | `test/schedule/next-cron.test.ts` |
| Functions, variables | camelCase | `nextWholeSecond`, `gracePeriodMs` |
| Function prefixes | `parseX` reads and validates input and throws. `nextX` is a pure next-run calculation. `createX` is a factory. `toX`/`fromX` convert. `isX`/`hasX` return booleans. | `parseDays`, `nextWindow`, `createFakeClock`, `toRunError` |
| Types, interfaces, classes | PascalCase, no `I` or `T` prefix | `TaskRuntime`, `Clock`, `MemoryStore` |
| Constants | CONSTANT_CASE for module-level fixed values | `MAX_TIMER_DELAY`, `RUNAWAY_STARTS_PER_SECOND` |
| Enum-like values | A `const` object plus a type with the same name. Never a TS `enum` (`erasableSyntaxOnly`). Values in SCREAMING_SNAKE. | `ErrorCode.NO_NEXT_RUN` |
| Private class state | `#field` / `#method()`, not the `private` keyword | `#inFlight`, `#withinRate()` |
| Units | Internal numbers carry their unit (`Ms`, `Sec`). Public options (inputs) take a `DurationInput` and have no suffix. What the scheduler reports (records, snapshots) is numbers with `Ms`. | internal `everyMs`, `startSec`; input `every: '5m'`, `timeout`, `gracePeriod`; output `durationMs`, `timeoutMs`, `retry.delayMs` |
| Timestamps | Internally epoch ms (`number`); `Date` in the public API; ISO strings in JSON records (`RunRecord`) | `scheduledFor: number` → `ctx.run.scheduledFor: Date` → `record.scheduledFor: string` |
| Events | `area:past-tense-verb` (or a state), lowercase | `run:finished`, `task:scheduled`, `scheduler:error` |
| Task names (user data) | `^[A-Za-z0-9_.:-]{1,80}$`; the name is the task's identity | `fetch-rates`, `x:update-db` |
| Packages | `@research-and-develop/task-scheduler-<name>` in `packages/<name>` | `task-scheduler-store-sqlite` |
| Imports | Relative, with the `.ts` extension. `import type` for type-only imports. No barrel files except `index.ts`. | `import type { Clock } from '../time/clock.ts';` |
| Branches | `feat/<topic>`, `fix/<topic>`, `chore/<topic>` | `feat/core-monorepo` |
| Commits | Conventional Commits, with the package as scope; `!` plus a `BREAKING CHANGE:` footer for breaking changes | `feat(core): add retries`, `fix(core): …` |

## Errors

- **Throw `TaskSchedulerError(code, message, { task?, cause? })`** for anything a user can cause. Use `ScheduleError`
  when the problem is a schedule field, and set `path` (`schedule.hours`).
- **Write messages that say what's wrong and what to do instead,** and quote the bad value:
  `unknown day "Funday"; use names like "Monday", "Mon" or "Mo"…`.
- **`invariant()` is only for internal "can't happen" checks.**
- **A new error code needs an entry in `ErrorCode`** with a one-line doc comment, plus a test that produces it.

## Testing

- **Use the fake clock for scheduler tests:** `makeScheduler()` from `test/helpers/scheduler.ts` (`createFakeClock`,
  `seededRandom`, captured `errors` and `logs`). Move time with `clock.advance()` / `advanceTo()`, and let async work settle with
  `clock.flush()`. Use Vitest fake timers only to test the real `systemClock` / `long-timer`.
- **Write dates in local time** with `local(y, month1to12, d, h, mi, s)`, and assert with `wall(ms)`. The `core` project runs in UTC.
  Anything about wall-clock behaviour also gets a case in `test/schedule/dst.dst.test.ts`, which runs in
  New York, Sydney, Lord Howe and Kolkata.
- **Pin randomness:** `random: () => 0` or `() => 0.999999` for the edges, `seededRandom(n)` for sweeps. No test may
  depend on `Math.random`.
- **Every bug fix adds a named test** to `test/scheduler/regressions.test.ts` (or next to the module it belongs to).
- **Public API changes update `test/types/api.types.ts`.** Use `@ts-expect-error` for misuse that must not compile.
- **The suite has no skipped or expected-failure tests.** Fix the code, or don't register the test (see `itIf` in the DST file).
  Guard: `scripts/guards/no-skipped-tests.test.ts`.
- **A test can't hang the run.** Anything that could loop goes behind a bounded helper. The fake clock throws when timers
  fire without time moving forward.

## Docs and changelog

- **A user-visible change** updates `packages/core/README.md` and the package's `CHANGELOG.md` (under "unreleased")
  in the same commit, plus the matching page in `docs/core/` if there is one.
- **The package README is the short npm page.** Details go in `docs/<topic>/`, linked with absolute GitHub URLs (npm
  doesn't resolve relative links).
- **Plans and audits** go in `docs/plans/YYYYMM/plan_YYYYMMDD_<slug>.md` and `docs/audits/YYYYMM/audit_YYYYMMDD_<slug>.md`,
  with the full date in the file name. Tick a plan's checklist in the same commit as the code. See `docs/README.md`.
- **Samples are runnable examples** in `examples/<area>-<name>/main.ts`, not code blocks that can rot.
- **Doc comments on exported symbols** describe behaviour and defaults. Comments explain *why*, not *what*.

## Git and publishing

- **Commit and push only when asked.** Run `npm run check` before committing.
- **Publishing to npm is outward-facing:** confirm with the maintainer first, and publish only from a green CI build.
  Never run `npm publish` or push a release tag yourself; prepare the release commit and let the maintainer do it.
- **Releases** follow [`docs/release/releasing.md`](docs/release/releasing.md): a package's first version is published
  by hand, later ones by `release.yml` with npm trusted publishing (provenance) when a tag like `core-v0.1.1` is pushed.
