# Examples

Small programs that use the packages the way a consumer would: they import from `@research-and-develop/task-scheduler`,
which resolves to the built workspace package.

| Example | Shows |
|---|---|
| [`core-quick-start`](core-quick-start/main.ts) | An `every` schedule, `runOnStart`, a dependent task, events, history |
| [`core-control`](core-control/main.ts) | Cron strings, retries, fan-in (`after: [...]`), `trigger()`, `pauseGroup()`, `maxConcurrent`, previews |

```sh
npm run build
node examples/core-control/main.ts   # Node 24+ runs TypeScript directly
npm run examples                     # runs them all, as CI does
```

**How CI keeps them working:**
- `npm run typecheck` type-checks every example against the built package.
- `npm run examples` runs each one and fails on a non-zero exit. Examples assert what they demonstrate.

**To add an example:** create `examples/<area>-<name>/main.ts` and add a row here. Keep it short, and finish within a
few seconds.
