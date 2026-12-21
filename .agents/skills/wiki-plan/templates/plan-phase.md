---
type: plan
title: {{Phase N, title}}
status: draft
created: {{YYYY-MM-DD}}
updated: {{YYYY-MM-DD}}
scope: {{packages/core, packages/<name>}}
related: [{{../YYYYMM/plan_YYYYMMDD_<slug>.md}}, {{../../core/<topic>.md}}]
---

# {{Phase N: title}}

{{One paragraph: what this phase gives users, in plain words.}}

## Why

<!-- The problem today, grounded in current behaviour (file:line), and what this unlocks.
     Summarise the review passes in one or two sentences once they have run. -->

## Decisions confirmed ({{YYYY-MM-DD}})

<!-- Each load-bearing choice the user confirmed, WITH its reason, so no later agent re-opens it. -->

1. **{{decision}}:** {{what was decided, and why}}

## Words used below

<!-- OPTIONAL: the plan's own terms, defined once. Delete if none. -->

- **{{term}}:** {{meaning}}

## A. {{First area of the design}}

<!-- User-visible behaviour first, then the mechanism. Defaults, edge cases, errors (code + message),
     what a restart or crash does. One lettered section per area; numbered subsections (A1, A2) if needed. -->

## B. {{Next area}}

## Errors, events, exports

<!-- New or changed error codes, events, exports and types. Rule 8: each arrives with its code and tests. -->

## Module layout

<!-- Every new or split file, its layer and its job. Files stay under 250 lines. -->

| File | Layer | Job |
|---|---|---|
| `{{packages/core/src/area/file.ts}}` | {{area}} | {{one responsibility}} |

## Docs, examples, release

<!-- Which docs/core page, package README, CHANGELOG and example change; the version this ships in. -->

## Milestones

<!-- Commit-sized groups, riskiest first. Each ends green on `npm run check`. -->

- **M1, {{name}}:** steps 1–{{n}}.

## Checklist

<!-- Tick each item in the same commit as its code. -->

- [ ] 1. {{step, with its tests}}
- [ ] 2. {{step}}
- [ ] {{n}}. Docs, example and CHANGELOG ({{which}}); `npm run check`, `npm run examples` and `npm run smoke` green.

## Not in this phase

- {{what this deliberately leaves out, and where it goes instead}}

## Review notes

<!-- Filled by the attack passes (wiki-plan Step 2): angles, what changed, what was verified. -->

- {{pass 1: angles → findings → fixed}}
- **Verdict:** {{ready for coding | blockers}}

## Risks

- **{{risk}}:** {{why it's risky; how it's gated or tested}}

## Changes while building

<!-- Dated notes added during the build; the sections above are not rewritten. -->
