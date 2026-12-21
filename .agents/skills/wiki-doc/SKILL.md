---
name: wiki-doc
description: >-
  Author or update an evergreen reference doc under docs/ or a package README.
  Use when documenting how a feature or area works: "document X", "write docs
  for", "update the docs", "explain how X works in the docs", or when a plan's
  docs item needs writing. Produces "how it works now" content (not a
  changelog) in the right place: docs/core/, docs/development/, docs/release/
  or a package README. Trigger even without the word "skill".
---

# Author a reference doc

Reference docs are the evergreen layer: the durable "how it works **now**". The spec is
[`docs/README.md`](../../../docs/README.md) (folders, names, [Writing docs](../../../docs/README.md#writing-docs)).
Examples of the target style: [`docs/core/persistence.md`](../../../docs/core/persistence.md),
[`docs/core/schedules.md`](../../../docs/core/schedules.md).

## What a reference doc is, and is not

- **Is:** how the feature behaves today: what a user writes, what happens, the defaults, the edge cases, the errors
  they can get and what to do about them. Written so a user (or an agent) can act without reading the source.
- **Is not:** a changelog or a plan. "We changed X to Y" becomes "X works like Y". The change story belongs in the
  CHANGELOG and the plan.

## Where it goes

- **For users of a package:**
  - the short version in the package README (its npm page), with absolute GitHub URLs to the details;
  - the details in `docs/core/<topic>.md` (later `docs/web/`, `docs/cli/`), one page per topic.
- **For working on the code** (conventions, testing, workspace, the code map): `docs/development/`. If an agent must
  read it before a kind of change, add a row to the "Read before you act" table in `AGENTS.md`.
- **For releasing:** `docs/release/releasing.md`.
- **A rule every task needs:** one or two lines in `AGENTS.md`, linking the detail. Costly-to-break rules only;
  everything else goes in a doc.
- **A runnable sample:** `examples/<area>-<name>/main.ts`, listed in `examples/README.md`, instead of a long code
  block.

If a doc on the topic exists, edit it in place; never add a second one. A new page gets a row in the folder table of
`docs/README.md`.

## Authoring

- **No frontmatter.** A `#` title, then a paragraph on what the feature does; start a new page from
  `templates/reference-doc.md` and drop sections that don't apply.
- **Verify against the current code** this session: names, defaults, error messages, timings. Run the example or a
  snippet when in doubt.
- **Plain words first:** what the user sees, then the mechanism. Tables for options and comparisons.
- **Link, don't restate** rules from `AGENTS.md` or another doc.
- **Never name the projects that use this library.**

## Close out

- Check every link and anchor you added resolves (relative inside `docs/`, absolute GitHub URLs from package READMEs).
- If you moved text, grep for references to the old location.
- If this does a plan's docs item, tick it in the same commit as the change it documents.
- Don't commit unless the user asks.
