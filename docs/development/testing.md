# Testing

Vitest 5, run by `npm test` as several projects (see `vitest.config.ts`): `core` in UTC, one DST project per time
zone, `store-sqlite` (core aliased to its sources) and `guards`. `npm run check` runs them all after the build and the
type-check.

## Writing tests

- **Use the fake clock for scheduler tests:** `makeScheduler()` from `test/helpers/scheduler.ts` (`createFakeClock`,
  `seededRandom`, captured `errors` and `logs`). Move time with `clock.advance()` / `advanceTo()`, and let async work
  settle with `clock.flush()`. For a sleep or a stall use `clock.jump()` (nothing fires on the way, then everything
  overdue fires late); for a wall-clock step use `clock.setTime()`. Use Vitest fake timers only to test the real
  `systemClock` / `long-timer`.
- **Write dates in local time** with `local(y, month1to12, d, h, mi, s)`, and assert with `wall(ms)`. The `core`
  project runs in UTC. Anything about wall-clock behaviour also gets a case in `test/schedule/dst.dst.test.ts`, which
  runs in New York, Sydney, Lord Howe and Kolkata.
- **Pin randomness:** `random: () => 0` or `() => 0.999999` for the edges, `seededRandom(n)` for sweeps. No test may
  depend on `Math.random`.
- **Every bug fix adds a named test** to `test/scheduler/regressions.test.ts` (or next to the module it belongs to).
- **Public API changes update `test/types/api.types.ts`.** Use `@ts-expect-error` for misuse that must not compile.
- **The suite has no skipped or expected-failure tests.** Fix the code, or don't register the test (see `itIf` in the
  DST file). Guard: `scripts/guards/no-skipped-tests.test.ts`.
- **A test can't hang the run.** Anything that could loop goes behind a bounded helper. The fake clock throws when
  timers fire without time moving forward.
- **A new state store runs `storeContract`** from `@research-and-develop/task-scheduler/testing`, the shared tests every
  `Store` passes.
- **Test files stay under 400 lines** (`file-size.test.ts`); split by behaviour when one grows.

## Guard tests

There is no eslint. Repo rules are **guard tests** in `scripts/guards/`, run by `npm test` as the `guards` Vitest
project (alone: `npx vitest run --project guards`). Need a new rule? **Add a guard test, not a linter.**

| Guard | Enforces |
|---|---|
| `real-time.test.ts` | `Date.now()`, `new Date()`, `Math.random()`, timers, `Atomics.wait` and `AbortSignal.timeout` only in their home module (rules 1, 5) |
| `bounded-loops.test.ts` | no loop without a condition (rule 4) |
| `module-state.test.ts` | no top-level `let`/`var` in package sources (rule 7) |
| `import-layers.test.ts` | core areas import downward only; a new area must be given a layer (rule 9) |
| `file-size.test.ts` | 250 lines for sources and scripts, 400 for tests (rule 9) |
| `house-syntax.test.ts` | no `enum`, `namespace` or `private`/`protected`/`public` modifiers |
| `package-imports.test.ts` | packages other than core import only `node:*`, their own files and core's public entry points |
| `no-skipped-tests.test.ts` | no `.skip`, `.only`, `.todo`, `.fails`, `xit`/`fit` |
| `release-notes.test.ts` | each package's changelog has dated notes for its current version (they become its GitHub release) |
| `skills.test.ts` | each project skill has a Claude Code stub with the same frontmatter, and its links resolve |

How to write one:
- **Read files through `readSources`** from `scripts/guards/lib/source.ts`, never a private directory walk.
- **Run code through `stripComments` first** (`{ blank: true }` to also blank strings, templates and regexes), or a
  comment naming the banned thing flags itself. Report positions with `findAll` / `describeMatches` (`path:line`).
- **Assert the guard scanned something**, so a broken file walk can't pass vacuously, and **test its own pattern** on a
  bad and a good sample.
- **Allowlists name each allowed file and why**, and fail when an entry is no longer needed.
- **The failure message says what to use instead.**
- **A design rule that has a guard names it** (`Guard: …`), and the guard is listed in the table above.
