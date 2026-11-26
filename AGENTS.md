# task-scheduler: agent instructions

A **zero-dependency task scheduler for Node.js**, written in TypeScript and published to npm as
`@research-and-develop/task-scheduler`. It's an npm-workspaces monorepo: `packages/core` is the scheduler,
and companion packages (store-sqlite, web, cli) are planned. The roadmap is in [`README.md`](README.md).
User docs and the migration guide from the old JS scheduler are in [`packages/core/README.md`](packages/core/README.md).

**Stack:**
- TypeScript 7 (`tsc -b`, project references)
- Vitest 5
- Node 24 for development (`.nvmrc`); consumers need Node 22.12 or newer
- ESM-only packages

## Where to look

| Path | What |
|---|---|
| `packages/core/src/index.ts` | The public API. Anything not exported here (or from `testing.ts`) is internal. |
| `packages/core/src/<area>/` | `time/`, `schedule/`, `task/`, `run/`, `execute/`, `scheduler/`, `events/`, `log/`, `store/`, `util/` |
| `packages/core/test/` | Mirrors `src/`. `helpers/` holds the fake-clock scheduler, `local()` dates and the property sweep. |
| `packages/core/test/scheduler/regressions.test.ts` | One named test per bug ever fixed |
| `scripts/check-packages.ts` | Repo rules: zero third-party dependencies, import boundaries, `exports` targets |
| `scripts/smoke-test.ts` | Packs core, installs it in a temp project, then imports, requires and type-checks it |
| `vitest.config.ts` | The `core` project (TZ=UTC) plus one DST project per time zone |

## Commands

```sh
npm run build          # tsc -b
npm run typecheck      # repo scripts + every package's src and tests (incl. test/types/*.types.ts)
npm test               # all Vitest projects (UTC + DST zones)
npm run check:packages # after build
npm run smoke          # after build; needs `npm run`, not plain node (uses npm_execpath)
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
2. **All wall-clock arithmetic goes through `time/calendar.ts`.** Step dates with `addDays`, and never call `setDate()` on
   an instant from another month.
3. **Parse, don't validate.** User input becomes a canonical, frozen value in exactly one place
   (`parseSchedule`, `normalizeTask`, `parseDuration`). That place throws a `ScheduleError` (with a `path`) or a
   `TaskSchedulerError`. Code downstream never re-checks or coerces raw input.
4. **Every search is bounded.** Loops that look for a time have an iteration or horizon cap and end with an error
   (`NO_NEXT_RUN`), never `while (true)`. `nextRunAt` asserts its result is after the cursor.
5. **Time comes from the injected `Clock`, and only `scheduler/planner.ts` arms run timers.** Nothing else calls `setTimeout`
   (`time/long-timer.ts` excepted). Timeouts use `clock.setTimer`, not `AbortSignal.timeout`.
6. **Runs never throw.** `run/run-task.ts` turns every ending (return, throw, returned Error, timeout, stop) into a
   finished `RunRecord`. Event listeners, the logger and the store can fail; that goes to `scheduler:error`
   and never stops scheduling.
7. **No module-level state.** No singletons and no global logger: everything hangs off one scheduler instance.
8. **Nothing is declared before it works.** Don't add an option, type field, event or error code until a phase implements
   it and it has tests.
9. **Small, single-purpose modules.** A file does one thing. If two areas need something, move it to the lower one.
   Areas import downward only:
   - `scheduler` (top)
   - `run`, `task`, `execute`, `events`, `store`, which share types with each other
   - `schedule`, `log`
   - `time`, `util`, `errors.ts` (bottom; `util` and `log` import nothing)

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
| Units | Internal numbers carry their unit (`Ms`, `Sec`). Public options take a `DurationInput` and have no suffix. | internal `everyMs`, `startSec`, `timeoutMs`; public `every: '5m'`, `timeout`, `gracePeriod` |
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
- **A test can't hang the run.** Anything that could loop goes behind a bounded helper. The fake clock throws when timers
  fire without time moving forward.

## Docs and changelog

- **A user-visible change** updates `packages/core/README.md` and the package's `CHANGELOG.md` (under "unreleased")
  in the same commit.
- **Doc comments on exported symbols** describe behaviour and defaults. Comments explain *why*, not *what*.

## Git and publishing

- **Commit and push only when asked.** Run `npm run check` before committing.
- **Publishing to npm is outward-facing:** confirm with the maintainer first, and publish only from a green CI build.
  The planned release flow is npm trusted publishing (provenance) from GitHub Actions.
