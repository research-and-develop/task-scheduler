---
name: wiki-audit
description: >-
  Scope, run, and record a rigorous codebase audit into docs/audits/. Use
  whenever the user wants a review or audit of code for bugs, timing, recovery,
  data-integrity or API flaws: "audit X", "review the persistence / scheduler /
  store code", "is this safe/correct", "check for bugs before we release",
  "security review". Interviews the scope, pulls the matching slice of the
  master checklist, fans out adversarial specialists, verifies findings, and
  writes a committed findings report with severity ranking and resolution
  tracking. Trigger even without the word "skill".
---

# Run and record an audit

Audits are committed under `docs/audits/YYYYMM/`. The spec is [`docs/README.md`](../../../docs/README.md); the
category catalog is [`AUDIT-CHECKLIST.md`](AUDIT-CHECKLIST.md) next to this file. An audit is a **living document**:
findings are tracked to resolution inside it.

## Posture (non-negotiable)

Audit adversarially. **Assume something is wrong until you have verified it is not.** Trace each path end to end
(public API → `normalizeTask` / `parseSchedule` → planner → dispatcher → `run-task` → `settle` → `endSequence` →
events, history and store) rather than judging files in isolation. For timing and concurrency, write out the sequence
of events step by step (timer fires, run starts, stop is called, save fails…). Where you can't verify a concern from
the code, say so and name what you'd need. Never invent file contents or line numbers.

## Step 1: interview the scope

1. **What to audit**, mapped to checklist categories:

   | Focus | Categories |
   |---|---|
   | `schedules` | 1 schedule maths & time · 2 timers & the clock |
   | `runs` | 3 runs & execution · 4 task lifecycle & control · 7 events, logging & errors |
   | `persistence` | 5 persistence & leases · 6 stores · 9 process & platform |
   | `api` | 8 public API & types · 12 docs & examples |
   | `release` | 11 packaging & release · 8 public API & types |
   | `testing` | 10 tests & guards |
   | `full` | all 12 |

2. **What surface**: the whole tree, one package or area, or a branch / commit range. Stamp the branch and short sha
   in the header.

Template: `templates/audit-scoped.md` for an area or a diff, `templates/audit-full.md` for the whole tree or several
areas.

## Step 2: run it (fan out, then converge)

Beyond a tiny scope, **fan out one specialist per category** in parallel (the Agent tool, or your harness's
equivalent). Give each the category's checklist and the files, not your conclusions. Each sweeps its category and
reports `file:line` findings. For a small review, work inline.

Reproduce where you can: a test with `makeScheduler()` and the fake clock, a `storeContract` run, or a script in a
`tmp/` folder (never tracked). Two real processes on one store need real files in a temp directory.

## Step 3: verify before you report

A sweep produces candidates, not conclusions. **Re-read every Critical/High finding at its cited line yourself**
and tag each one:

- `verified`: you re-opened the exact code (or ran a reproduction) and confirmed it.
- `agent-reported`: a sweep flagged it and you did not re-open it (lower confidence).

Drop or downgrade anything that doesn't survive a second read. Group findings with a shared root cause under
"Systemic patterns".

## Step 4: write the report

- **Path:** `docs/audits/YYYYMM/audit_YYYYMMDD_<slug>.md`, and a row in the Audits table of `docs/README.md`.
- Frontmatter: `type: audit`, `title`, `status: open`, `created`/`updated` = today, `scope` (packages),
  `related` (relative paths, e.g. the plan that fixes it).
- Follow the template: header, severity meaning, **"Verified working (no action needed)"**, then findings ranked
  most severe first. Each finding: the defect, a realistic trigger → failure scenario, a specific fix, and the test
  that closes it (a named regression test for a bug).

## Tracking findings to resolution

As fixes land (often through a `wiki-plan` plan), mark each finding in place, `✅ FIXED {{date}}: <what changed>`,
and keep "Top N to fix first" current. When **every** finding is closed, set `status: resolved` and bump `updated`.

## Reminders

- The output goes in `docs/`, never a scratchpad.
- Correctness and safety over style. If a category is solid, say so briefly rather than inventing concerns.
- Never name the projects that use this library in the report.
- Don't commit unless the user asks.
