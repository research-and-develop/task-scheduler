# Code conventions

How code in this repo is named and shaped. The design rules in [`AGENTS.md`](../../AGENTS.md#design-rules) come
first; this page is the detail behind them.

## Naming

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

`enum`, `namespace` and the `private`/`protected`/`public` modifiers fail `house-syntax.test.ts`.

## Public API

- **The public API is what `packages/core/src/index.ts` (and `testing.ts`) export.** Everything else is internal and
  may change in any release.
- **Nothing is declared before it works** (design rule 8): an option, type field, event or error code arrives with
  the code that implements it and its tests.
- **Every public change updates `test/types/api.types.ts`** (each package has one). Use `@ts-expect-error` for
  misuse that must not compile.
- **Doc comments on exported symbols** describe behaviour and defaults. Comments elsewhere explain *why*, not *what*.
- **A user-visible change** also updates docs and the changelog: see [Writing docs](../README.md#writing-docs).

## Errors

- **Throw `TaskSchedulerError(code, message, { task?, cause? })`** for anything a user can cause. Use `ScheduleError`
  when the problem is a schedule field, and set `path` (`schedule.hours`).
- **Write messages that say what's wrong and what to do instead,** and quote the bad value:
  `unknown day "Funday"; use names like "Monday", "Mon" or "Mo"…`.
- **`invariant()` is only for internal "can't happen" checks.**
- **A new error code needs an entry in `ErrorCode`** with a one-line doc comment, plus a test that produces it.
- **Runs never throw, and neither does scheduling** (design rule 6): failures of listeners, the logger and the store
  go to `scheduler:error`.
