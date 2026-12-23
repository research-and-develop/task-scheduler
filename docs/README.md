# Docs

Documentation for the task-scheduler monorepo. Each package's README is its short npm page and links here
for the details.

| Folder | What's in it |
|---|---|
| [`core/`](core/) | The scheduler in depth: [schedules](core/schedules.md), [dependencies](core/dependencies.md), [retries, overlap and concurrency](core/retries-and-overlap.md), [runtime control](core/runtime-control.md), [persistence](core/persistence.md) |
| [`development/`](development/) | Working on the code: [code map](development/code-map.md), [conventions](development/conventions.md), [testing and guards](development/testing.md), [workspace](development/workspace.md) |
| [`release/`](release/) | [How to release](release/releasing.md): the first publish by hand, then tags and the Release workflow |
| [`plans/`](plans/) | One plan per piece of work, before and while it is built: `plans/YYYYMM/plan_YYYYMMDD_<slug>.md` |
| [`audits/`](audits/) | Reviews of the code or the process: `audits/YYYYMM/audit_YYYYMMDD_<slug>.md` |

More topic folders (`architecture/`, later `web/` and `cli/`) appear when there is something to put in them.
Runnable samples live in [`../examples/`](../examples/), not in markdown, so CI keeps them working.

## Three layers

| Layer | What it is | Where |
|---|---|---|
| **Rules** | What every task needs, and which doc to read before which change | [`AGENTS.md`](../AGENTS.md) |
| **Procedures** | Reusable "how to do X" for agents | skills in `.agents/skills/` (see [Skills](#skills)) |
| **Docs** | Reference docs, plans, audits | `docs/**`, package READMEs |

A plan or audit **links** to `AGENTS.md` and the docs it names; it never restates their rules. A rule goes in
`AGENTS.md` only if every task needs it and breaking it is costly; everything else goes in a doc, with a row in its
"Read before you act" table if an agent must read it before a kind of change.

## Conventions

- **File names** are kebab-case. Plans and audits carry the **full date** they were started: `plan_20261127_phase-2-control.md`,
  filed under the month (`plans/202611/`).
- **Reference docs** (`core/`, `development/`, `release/`) have no frontmatter: a `#` title, then "how it works now".
- **Frontmatter** on plans and audits:

  ```yaml
  ---
  type: plan            # or audit
  title: Phase 2, control and reliability
  status: in-progress   # plans: draft | in-progress | done | abandoned; audits: open | resolved
  created: 2026-11-27
  updated: 2026-11-27
  scope: packages/core
  related: []           # relative paths to the plans, audits and docs it connects to
  ---
  ```

- **Plans hold a checklist.** Tick an item in the same commit as the code that does it, and set `status: done`
  when the last one is ticked. Bump `updated` on every edit.
- **Plans aren't rewritten after the fact.** If the design changes while building, add a dated note under
  *Changes while building* instead.
- **Audit findings are closed in place** (`✅ FIXED 2026-12-21: what changed`); an audit is `resolved` when every
  finding is.
- **Add every plan and audit to the tables below.**

## Writing docs

- **A user-visible change** updates the package README and its `CHANGELOG.md` (under "unreleased") in the same
  commit, plus the matching page in `docs/core/` if there is one.
- **The package README is the short npm page.** Details go in `docs/<topic>/`, linked with absolute GitHub URLs (npm
  doesn't resolve relative links).
- **Samples are runnable examples** in `examples/<area>-<name>/main.ts`, listed in
  [`examples/README.md`](../examples/README.md), not code blocks that can rot. Short snippets in docs are fine.
- **Describe how things work now**, not how they changed: the change story belongs in the CHANGELOG and the plan.
- **Never name the projects that use this library.**

## Skills

Project skills follow the open `SKILL.md` format: `wiki-plan` (plans), `wiki-audit` (audits) and `wiki-doc`
(reference docs). The **only** full copy of each lives in `.agents/skills/<name>/`, which Codex, Gemini CLI and
OpenCode read. Claude Code reads only `.claude/skills/`, and symlinks are unreliable on Windows, so
`.claude/skills/<name>/SKILL.md` is a **stub**: the same frontmatter, and a body that sends the agent to the full skill.

- Edit only the `.agents/skills/` copy. If you change `name` or `description`, copy the frontmatter block to the stub.
- Guard: `scripts/guards/skills.test.ts` fails if a stub is missing, its frontmatter differs, it doesn't point at its
  skill, or a link inside a skill doesn't resolve.

## Plans

| Date | Plan | Status |
|---|---|---|
| 2026-11-27 | [Phase 2, control and reliability](plans/202611/plan_20261127_phase-2-control.md) | done |
| 2026-11-27 | [Core API upgrade](plans/202611/plan_20261127_core-api-upgrade.md) | done |
| 2026-12-04 | [Phase 3, persistence](plans/202612/plan_20261204_phase-3-persistence.md) | done |
| 2026-12-21 | [Persistence hardening before the first release](plans/202612/plan_20261221_persistence-hardening.md) | done |
| 2026-12-23 | [Phase 4, executors](plans/202612/plan_20261223_phase-4-executors.md) | draft |

## Audits

| Date | Audit | Status |
|---|---|---|
| 2026-12-21 | [Persistence before the first release](audits/202612/audit_20261221_persistence-pre-release.md) | resolved |
