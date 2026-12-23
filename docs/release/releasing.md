# Releasing

Packages are published to npm by [`.github/workflows/release.yml`](../../.github/workflows/release.yml) when a
tag `<package folder>-v<version>` is pushed: `core-v0.1.1` publishes `packages/core` at 0.1.1. The workflow
authenticates with **npm trusted publishing**: no npm token is stored anywhere, and every version gets a provenance
statement linking it to the commit and workflow run that built it.

After publishing, the workflow creates the version's [GitHub release](https://github.com/research-and-develop/task-scheduler/releases)
from its section of the package's `CHANGELOG.md` ([`scripts/release-notes.ts`](../../scripts/release-notes.ts)). Core's
stable versions get the repository's "Latest" badge.

npm can only trust a workflow for a package that already exists, so **a package's first version is published by
hand**, and every later one by the workflow.

## Rules

- **Release only from master, from a commit CI built green.** The workflow refuses a tag on a commit that isn't on
  master.
- **A version is published once.** npm never accepts the same version again, even after an unpublish.
- **Versions follow semver; under 1.0, a minor bump (0.1 → 0.2) may break the API** and a patch (0.1.0 → 0.1.1) may
  not. A dependency on `^0.1.0` accepts only 0.1.x.
- **The CHANGELOG is written as you go,** under `## Unreleased` at the top. The release commit turns that heading
  into `## <version> (<date>)`, with the date as `YYYY-MM-DD`. The workflow publishes nothing without that section.

## First release of a package (by hand)

1. **Log in to npm** on your machine, with an account that can publish to the `@research-and-develop` scope:
   `npm whoami`, or `npm login` if it asks for auth. Keep 2FA on; `npm publish` asks for a one-time code.
2. **Start from the release commit,** clean and up to date, with CI green on it:
   ```sh
   git checkout master && git pull && git status   # nothing to commit
   ```
3. **Check it locally, as CI does:**
   ```sh
   npm ci && npm run check && npm run examples && npm run smoke
   ```
4. **Look at what would be published:**
   ```sh
   npm publish --workspace packages/core --access public --dry-run
   ```
   It should list only `dist/`, `README.md`, `LICENSE`, `CHANGELOG.md` and `package.json`.
5. **Publish:**
   ```sh
   npm publish --workspace packages/core --access public
   ```
   `prepack` builds the package first. A version published by hand has no provenance; later ones get it from CI.
6. **Wait until it's live:** `npm view @research-and-develop/task-scheduler version` prints the new version, and it installs in
   an empty folder. npm can take about 10 minutes. Don't tag before that: the workflow wouldn't find the version on
   npm, would try to publish it itself, and would fail.
7. **Tag the commit** you published from:
   ```sh
   git tag core-v0.1.0 && git push origin core-v0.1.0
   ```
   The Release workflow runs, sees that 0.1.0 is on npm, and only creates the GitHub release. That also creates the
   `npm` environment on GitHub.
8. **Make the workflow a trusted publisher.** npm's docs say a new trusted publisher that isn't used for a publish
   within about 2 days expires, so do this step when the next release is close, or set it up again if it has expired.
   On npmjs.com, open the package → *Settings* → *Trusted publishing*, choose GitHub Actions, and enter (recent npm
   versions can do the same with `npm trust github`):

   | Field | Value |
   |---|---|
   | Organization or user | `research-and-develop` |
   | Repository | `task-scheduler` |
   | Workflow filename | `release.yml` |
   | Environment name | `npm` |
   | Allowed actions | allow `npm publish` (a new publisher may only run `npm stage publish` by default) |

   npm doesn't check these values when you save, and they can't be edited: delete the publisher and add it again.

9. **Turn off token publishing.** In the same settings, set *Publishing access* to *Require two-factor
   authentication and disallow tokens*. Trusted publishing still works, and a leaked token can't publish.
10. **Optional, on GitHub:** *Settings* → *Environments* → `npm`. Limit it to tags matching `*-v*`, and add yourself as
    a required reviewer if you want to approve each publish.

### store-sqlite's first release

`@research-and-develop/task-scheduler-store-sqlite` 0.1.0 is published by hand too, with the steps above and
`packages/store-sqlite` in place of `packages/core`:
- **Publish core 0.2.0 first.** Its peer dependency (`^0.2.0`) needs it: `npm publish` doesn't check, but installing
  store-sqlite does.
- The tag is `store-sqlite-v0.1.0`.
- **Each package has its own trusted publisher** (step 8) and its own publishing access (step 9). Set them up on the
  new package's npmjs.com page.
- Later versions go through the workflow like core's: `npm version 0.1.1 --workspace packages/store-sqlite
  --no-git-tag-version`, then the tag `store-sqlite-v0.1.1`.
- A core release that changes the `Store` interface (0.3.0) needs a store-sqlite release with the new peer range.

## Every later release (by the workflow)

1. **Bump the version** without tagging:
   ```sh
   npm version 0.1.1 --workspace packages/core --no-git-tag-version
   ```
2. **Update the docs:** in the package's `CHANGELOG.md`, turn `## Unreleased` into `## 0.1.1 (YYYY-MM-DD)`; in the root
   `README.md`, the version in the packages table.
3. **Commit and push:** `chore(core): release 0.1.1`. Wait for CI to go green on it.
4. **Tag that commit and push the tag:**
   ```sh
   git tag core-v0.1.1 && git push origin core-v0.1.1
   ```
5. **Watch the Release run** in GitHub Actions. It checks the tag against `package.json`, runs the full check, examples
   and smoke test, publishes, and creates the GitHub release. If the `npm` environment has a required reviewer, it waits
   for their approval first. About 10 minutes later the npm page shows the version, with a provenance badge.

A pre-release version (`0.2.0-beta.1`) is published under the npm dist-tag `next`, so `npm install` keeps getting the
latest stable version.

## When something goes wrong

- **The run failed before publishing** (wrong tag, failing check): fix it on master, then move the tag:
  ```sh
  git push --delete origin core-v0.1.1 && git tag -d core-v0.1.1
  git tag core-v0.1.1 <fixed commit> && git push origin core-v0.1.1
  ```
- **It's on npm, but the `github-release` job failed:** run the failed job again in GitHub Actions. A release that
  already exists is left as it is; edit its text on GitHub.
- **A published version is broken:** publish a fixed patch version. Mark the broken one with
  `npm deprecate @research-and-develop/task-scheduler@0.1.1 "<what's wrong; use 0.1.2>"`. Don't unpublish: npm
  restricts it, and the version number can never be used again anyway.
- **The publish step says it isn't authorised:** compare the trusted publisher settings on npmjs.com with the
  workflow's file name, the repository and the `environment:` in `release.yml`; all must match exactly. Check too that
  its allowed actions include `npm publish`, and that it hasn't expired (step 8).
