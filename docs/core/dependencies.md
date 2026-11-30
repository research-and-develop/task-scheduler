# Dependencies: after, when, fan-in

A task with `after` has no schedule of its own. It runs when its parent tasks' runs end, and receives what they
returned.

```ts
scheduler
    .add({ name: 'load', schedule: { every: '5m' }, retry: { attempts: 3 }, action: fetchRates })
    .add({ name: 'save', after: 'load', action: ctx => store(ctx.input) })
    .add({ name: 'alert', after: 'load', when: 'failed', overlap: 'queue', action: ctx => notify(ctx.chain[0]) });
```

- `after` names one task, or several (`after: ['rates', 'prices']`).
- A dependent task can't have `schedule` or `runOnStart`, and can't run after itself.
- The graph is checked when the scheduler starts, and again for each task added to a running scheduler: an unknown
  parent (`UNKNOWN_PARENT`) or a loop (`DEPENDENCY_CYCLE`) is rejected.
- `remove()` refuses to remove a task while others run after it (`HAS_DEPENDENTS`).

## When a child runs: `when`

A parent's outcome is judged when its **run sequence** ends: its first attempt plus any retries. A parent that fails,
retries and then succeeds counts as one success.

| `when` | One parent | Several parents (`after: [...]`) | `ctx.input` |
|---|---|---|---|
| `'succeeded'` (default) | each succeeded sequence | once **every** parent has succeeded since the last run | the result, or `{ name: result }` |
| `'failed'` | each failed sequence | each failed sequence of **any** listed parent; no waiting for the others | always `undefined` |
| `'finished'` | each sequence end | once every parent has finished, any outcome, since the last run | the result, or `{ name: result }` with **every** parent's key; `undefined` for a parent that failed |

- **"Failed"** means the sequence ended other than `success`: `failure`, `timeout` or `cancelled`. The values are
  past-tense verbs on purpose: `'failed'` includes timeouts, which `'failure'` would seem to exclude.
- **`'succeeded'` and a failure:** the failed parent's pending success is dropped, and the child gets `run:skipped`
  with reason `parent-failed`.
- **`'failed'` and a success:** nothing happens. The child isn't due, so there's no skip event.
- **Why `'failed'` doesn't wait for all parents:** an alert shouldn't wait for an unrelated parent to fail as well.
  The handler sees what failed in `ctx.chain[0]`.
- **`'finished'` and repeated finishes:** a newer finish replaces the older one, so two finishes of the same parent
  before a sibling finishes produce one run, with the latest.
- A parent run that was skipped, or never started, hasn't finished: a `'finished'` join keeps waiting.

### Failure handlers and overlap

Two parents failing at the same moment trigger two runs of a `'failed'` child. With the default `overlap: 'skip'` the
second is skipped (`overlap`). **Use `overlap: 'queue'` for failure handlers**, so no failure goes unreported.

### Sequences that are given up

A parent whose pending retry is dropped by `pause()`, `remove()`, `stop()` or the runaway guard ends its sequence
**quietly**: its children neither run nor get a skip event, whatever their `when`. Pausing a task to stop it failing
doesn't page its failure handler. (`trigger()` still resolves, with the failed attempt.)

## What the child sees

- **`ctx.input`**: see the table above. With several parents it's always a record, even `after: ['rates']`.
- **`ctx.chain`**: the parent runs that led here, nearest first: the direct parents in `after` order, then their
  ancestors, each run once. In a diamond, a shared ancestor appears once.
  - Each entry has `id`, `task`, `startedAt`, `finishedAt`, `durationMs`, **`outcome`**, `error` (when it failed) and
    `result` (when it succeeded).
  - With `'failed'` or `'finished'`, entries may be failures: check `outcome` before using `result`.
- **`ctx.run.trigger`** is `'dependency'`, and the run's record lists the parents in `parentRunIds`.

Results stay in memory only. They're never stored, so after a restart a child's pending fan-in starts over.

## Typed tasks: `defineTask`

Inline `add({ after: 'load', … })` leaves `ctx.input` as `unknown`, because a name says nothing about what `load`
returns. `defineTask` types a definition and returns it unchanged, as a **`TaskRef`**: a handle that carries the
task's name, result, args and input types.

```ts
import { createScheduler, defineTask } from '@research-and-develop/task-scheduler';

const load = defineTask({ name: 'load', schedule: { every: '5m' }, action: async () => fetchRates() });
const save = defineTask({ name: 'save', after: load, action: ctx => store(ctx.input) });        // ctx.input: Rates | undefined
const alert = defineTask({ name: 'alert', after: [load, save], when: 'failed', action: ctx => page(ctx.chain[0]) });

const scheduler = createScheduler().add(load).add(save).add(alert);
await scheduler.trigger(save, { input: rates });   // input is checked against Rates
scheduler.pause(load);                             // every method that takes a name takes a ref
```

**How `ctx.input` is typed** (it is also `undefined` for a manual run without `input`, so it's always `| undefined`):

| `after` | `ctx.input` |
|---|---|
| one ref | the parent's result (what its action returns, awaited) |
| a list | `{ load: Rates, save: number }`: each parent's result under its name |
| a plain name | `unknown` |
| any, with `when: 'failed'` | `undefined` |
| a list, with `when: 'finished'` | each value `\| undefined`, for a parent that failed |

- **The name** is inferred as a literal type. A name typed only as `string` makes the record key `string`.
- **`args`** is inferred from the definition's `args`, and is `undefined` without it.
- **Refs everywhere:** `get`, `trigger`, `pause`, `resume`, `remove` and `update` take a ref as well as a name, and
  `after` takes refs, names or a mix. At runtime a ref is just the definition: any object with a string `name`.
- **`trigger(ref, { args, input })`** is typed by the ref; with a plain name the options are `unknown`.
- `defineTask` doesn't validate; `add()` does, as for any definition. `Scheduler` itself isn't generic, so `add()`
  still returns the scheduler for chaining.

## Fan-in

`after: ['rates', 'prices']` with `when: 'succeeded'` runs the task once **each** parent has succeeded since the task
last ran.

- **A parent runs several times before the others:** the latest success counts.
- **A parent's run doesn't succeed:** that parent's pending success is dropped, and `run:skipped` (`parent-failed`) is
  emitted.
- The condition belongs to the task, not to each parent: one task can't wait for `a` to succeed and `b` to fail.
