# Workspace

The repo is an npm-workspaces monorepo. The rules every task needs are in [`AGENTS.md`](../../AGENTS.md#rules-that-always-apply);
this page has the detail for changing the workspace itself.

## Dependencies

- **No third-party runtime dependencies, in any package.** Use Node built-ins only: `node:http`, `node:sqlite`,
  `util.parseArgs`, `worker_threads`, `child_process`. Dev tools go in the root `devDependencies` only.
- **Import built-ins with the `node:` prefix** (`node:crypto`, not `crypto`). `check:packages` fails otherwise.
- **Companion packages depend on core as a peer dependency**, pinned to core's minor (`^0.2.0` means 0.2.x only for
  0.x). A core minor that changes the `Store` interface comes with a release of each store package.

## Import direction

- `core` imports only `node:*`.
- `store-sqlite` and `web` may import `core`, as a peer dependency, and only through its public entry points
  (`package-imports.test.ts`).
- `cli` may import `core`, `web` and `store-sqlite`.
- Nothing imports `cli`, and `web` and `store-sqlite` never import each other.

`scripts/check-packages.ts` checks this through `ALLOWED_IMPORTS`.

## Adding a package

1. Create `packages/<name>/` with `package.json`, `tsconfig.json` and `tsconfig.test.json`.
2. Add it to `workspaces` in the root `package.json`. **List workspaces explicitly in dependency order**, never as a
   glob: npm runs a glob alphabetically.
3. Add a reference in the root `tsconfig.json`.
4. Add a project in `vitest.config.ts`.
5. Add an entry in `ALLOWED_IMPORTS` in `scripts/check-packages.ts`.
6. Add it to `scripts/smoke-test.ts`, the root README's package table, and a row in the [code map](code-map.md).
7. Its first version is published by hand: see [releasing](../release/releasing.md).

## Files git tracks

**`.gitignore` is an allowlist.** The `packages/*` patterns cover `src`, `test`, configs and docs. Any other new kind
of file needs its own `!` line, or git silently ignores it. Check with `git status` after adding files. `tmp/`
folders are never tracked: use them for one-off investigations.

## Published output

- **ESM only.** Consumers can still `require()` it (Node 24); the smoke test checks that.
- **Never use top-level `await` in a published package.** It breaks `require()` of our ESM output.
- **`exports` targets must exist after the build**; `check:packages` checks them.
