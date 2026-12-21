# task-scheduler

A zero-dependency task scheduler for Node.js, and the packages around it.

| Package | What it is | Status |
|---|---|---|
| [`@research-and-develop/task-scheduler`](packages/core) | The scheduler: schedules and cron strings, task chains and fan-in, retries, overlap and concurrency control, runtime control, events, run history, task state across restarts (`FileStore`) and catch-up of missed runs | 0.2.0 |
| [`@research-and-develop/task-scheduler-store-sqlite`](packages/store-sqlite) | A state store on `node:sqlite`, for production: task state, leases and run history in one file | 0.1.0 |
| `@research-and-develop/task-scheduler-web` | HTTP API, live event stream and web dashboard | planned |
| `@research-and-develop/task-scheduler-cli` | Run and control schedulers from the command line | planned |

**Rules for every package:**
- No third-party runtime dependencies: Node.js built-ins only.
- `core` imports nothing but `node:*`.
- Other packages may depend on `core`. Nothing may import `cli`, and `web` and `store-sqlite` must not import each other.

`npm run check:packages` enforces these rules.

## Development

Requires Node.js 24 (see `.nvmrc`), for development and for consumers.

House rules are in **[AGENTS.md](AGENTS.md)**, with the detail (conventions, testing, workspace) in [`docs/development/`](docs/development/).

```sh
npm install
npm run build          # tsc -b over all packages
npm run typecheck      # sources, tests and type assertions
npm test               # Vitest: core (UTC), DST tests in 4 time zones, guard tests
npm run check:packages # zero-dependency and import-boundary rules (after build)
npm run smoke          # pack core, install it in a temp project, import/require/type-check it
npm run examples       # run examples/*/main.ts against the built packages (after build)
npm run check          # build + typecheck + test + check:packages
```

**Layout:**
- `packages/<name>/src`: sources.
- `packages/<name>/test`: tests, mirroring `src`.
- [`docs/`](docs/README.md): topic docs, plans and audits.
- [`examples/`](examples/README.md): runnable samples, checked in CI.

**To add a package:**
1. Create `packages/<name>` with `package.json`, `tsconfig.json` and `tsconfig.test.json`.
2. Add it to `workspaces` in dependency order. Don't use a glob: npm would build it alphabetically.
3. Add it to the root `tsconfig.json` references.
4. Add a project to `vitest.config.ts`.
5. Add it to `ALLOWED_IMPORTS` in `scripts/check-packages.ts`.

`.gitignore` is an allowlist. The `packages/*` patterns already cover new packages' `src`, `test`, configs and docs. Any other new kind of file needs its own `!` line.

## Roadmap

1. **Core.** Done in 0.1.0: modular core, all schedule kinds, chains, timeouts, events, history, fake clock.
2. **Control.** Done in 0.1.0: retries with backoff, overlap policies and concurrency limits, `trigger`/`pause`/`resume`/`remove`/`cancel`, fan-in (`after: [...]`), day-of-month and month fields, cron strings ([plan](docs/plans/202611/plan_20261127_phase-2-control.md)).
   Also in 0.1.0, the core API upgrade: `L` and nth-weekday days, overnight windows, `from`/`until`/`times`, failure
   handlers (`when`), `pauseAfterFailures`, `update()`, `settled()`, paged history and typed tasks with `defineTask`
   ([plan](docs/plans/202611/plan_20261127_core-api-upgrade.md)).
3. **Persistence.** Done in core 0.2.0: state stores with leases, `FileStore`, catch-up of missed runs (`catchUp`,
   `catchUpWithin`) and `every` countdowns that survive restarts
   ([plan](docs/plans/202612/plan_20261204_phase-3-persistence.md)). The `store-sqlite` package (0.1.0) adds
   `SqliteStore` for production.
4. **Executors.** Running tasks in worker threads or as child processes / shell commands.
5. **Web.** JSON API, live updates over Server-Sent Events, and a no-build dashboard.
6. **CLI.** Run a scheduler from a config file, and inspect or control it through the daemon.
7. **1.0.** Per-schedule time zones, metrics, and an API freeze.

## License

ISC
