---
name: wiki-plan
description: >-
  Brainstorm, write, harden or update a tracked implementation plan in
  docs/plans/. Use whenever the user wants to plan work before building: "let's
  plan X", "write a plan for", "how should we approach X", "attack this plan",
  "plan the next phase", or to update a plan's status, checklist or notes.
  Writes a committed plan from a phase (multi-milestone) or light
  (single-change) template, then attacks it from several angles until it is
  ready for coding. Trigger even without the word "skill".
---

# Author a tracked plan

Spec: [`docs/README.md`](../../../docs/README.md) (names, frontmatter, statuses). A phase plan covers one phase of
the roadmap in the root [`README.md`](../../../README.md); a light plan covers one focused change. The plans already
in [`docs/plans/`](../../../docs/plans/) show the house style: read the newest one before writing.

## Step 0: brainstorm first. Do NOT open with a file.

1. Understand the task, the current behaviour and why it matters. Read the code; cite `file:line`.
2. Surface the real decisions and **get the user to confirm the load-bearing ones**: public API shape (rule 8:
   nothing declared before it works), defaults, what a restart or a crash does, what a store must guarantee,
   breaking changes and the version they need, what goes in core versus a companion package. They become
   "Decisions confirmed (date)", so no later agent re-opens them.
3. Ask the user in plain words, one decision at a time, with a recommended option and its trade-off. If they
   counter-propose, converge in chat **before** editing the file.
4. Decide the docs impact: which `docs/core/` page, package README and CHANGELOG change, which example is added, or
   "no doc needed" and why.

## Step 1: write it

- **Phase** (`templates/plan-phase.md`): a roadmap phase or anything with milestones, new modules, several
  commits. **Light** (`templates/plan-light.md`): one focused change. Unsure? Light; promote it later.
- **Path:** `docs/plans/YYYYMM/plan_YYYYMMDD_<slug>.md` (today's date; the folder is its month). Frontmatter:
  `status: draft`, `created`/`updated` today, `scope` the packages, `related` as relative paths. Add a row to the
  Plans table in `docs/README.md`.
- **Link, don't restate** anything `AGENTS.md` or the docs in its "Read before you act" table cover. The plan holds
  only what is unique to this work.
- **Write for the maintainer, then for the agent that builds it:** plain words, the user-visible behaviour first,
  the mechanism after. Define the plan's own terms in "Words used below".
- **Module layout** names every new or split file and its layer, within the 250-line limit.
- **Checklist items are commit-sized**, each with its tests. Keep the docs/examples/release items.

## Step 2: attack it until it is robust

When the draft is ready, attack it from different angles, **unprompted**. Fix what each pass finds, then attack
again: fixes create new flaws. Stop only when a full pass across every angle finds nothing new.

| Angle | Ask |
|---|---|
| Missed surfaces | Grep the option, event, error code or rule it changes across `packages/`, `docs/`, `examples/`, READMEs and CHANGELOGs. Is every copy covered? |
| Unverified claims | Is each "only caller", "can't happen" or "Node does X" proven this session at `file:line` or by a run? |
| Time | DST gaps and overlaps, month ends, long timers, a clock that jumps, fake-clock versus real-clock behaviour? |
| Failure | A run that throws or hangs, a listener or logger that throws, a store that fails, a crash mid-save, a restart? |
| Concurrency | Two schedulers on one store, overlapping runs, async ordering between a stop and a finishing run? |
| Compatibility | Public API and types, semver for 0.x, stored state from an older version, peer-dependency ranges? |
| Design rules | Each of the nine in `AGENTS.md`, zero dependencies, import direction? |
| Platform and cost | Windows paths and file locking, Node 24, blocking the event loop, fsync cost, Docker? |
| Testability | Can each checklist item be proven with the fake clock and a test, with nothing left to taste? |
| Order and scope | Riskiest step first? Anything simpler, or not needed yet? |

- **Phase plans:** fan out one subagent per angle (or a few angles each) with the plan and the code, not your
  reasoning, so they are not anchored on your view. Re-read every finding yourself before folding it in.
- Record the passes in **Review notes**: angles run, what changed, what was verified. A risk you can't remove goes
  under "Risks".
- End with a verdict: **ready for coding**, or the concrete blockers and the decision you need from the user.

## Updating a plan while building

- Set `status: in-progress` when the first item starts.
- **Tick a checklist item in the same commit as its code**, once `npm run check` is green.
- **Don't rewrite the plan after the fact.** A design change while building gets a dated note under *Changes while
  building* (what changed and why, with numbers if it was measured). A change to a confirmed decision goes back to
  the user, and gets its own attack pass before coding resumes.
- Bump `updated`. `status: done` when the last item is ticked; update the Plans table in `docs/README.md` and the
  roadmap in the root `README.md`.

Plans live in `docs/`, never a scratchpad. Don't commit unless the user asks.
