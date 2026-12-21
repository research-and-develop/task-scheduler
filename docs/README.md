# Docs

Documentation for the task-scheduler monorepo. Each package's README is its short npm page and links here
for the details.

| Folder | What's in it |
|---|---|
| [`core/`](core/) | The scheduler in depth: [schedules](core/schedules.md), [dependencies](core/dependencies.md), [retries, overlap and concurrency](core/retries-and-overlap.md), [runtime control](core/runtime-control.md), [persistence](core/persistence.md) |
| [`release/`](release/) | [How to release](release/releasing.md): the first publish by hand, then tags and the Release workflow |
| [`plans/`](plans/) | One plan per piece of work, before and while it is built: `plans/YYYYMM/plan_YYYYMMDD_<slug>.md` |
| `audits/` | Reviews of the code or the process: `audits/YYYYMM/audit_YYYYMMDD_<slug>.md` (none yet) |

More topic folders (`architecture/`, later `web/` and `cli/`) appear when there is something to put in them.
Runnable samples live in [`../examples/`](../examples/), not in markdown, so CI keeps them working.

## Conventions

- **File names** are kebab-case. Plans and audits carry the **full date** they were started: `plan_20261127_phase-2-control.md`.
- **Frontmatter** on plans and audits:

  ```yaml
  ---
  type: plan            # or audit
  title: Phase 2, control and reliability
  status: in-progress   # draft | in-progress | done | abandoned
  created: 2026-11-27
  updated: 2026-11-27
  scope: packages/core
  related: []
  ---
  ```

- **Plans hold a checklist.** Tick an item in the same commit as the code that does it, and set `status: done`
  when the last one is ticked.
- **Plans aren't rewritten after the fact.** If the design changes while building, add a dated note under
  *Changes while building* instead.

## Plans

| Date | Plan | Status |
|---|---|---|
| 2026-11-27 | [Phase 2, control and reliability](plans/202611/plan_20261127_phase-2-control.md) | done |
| 2026-11-27 | [Core API upgrade](plans/202611/plan_20261127_core-api-upgrade.md) | done |
| 2026-12-04 | [Phase 3, persistence](plans/202612/plan_20261204_phase-3-persistence.md) | in-progress |
