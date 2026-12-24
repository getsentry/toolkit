# GitHub Actions

Toolkit CI covers the CLI, MCP, and shared packages. The Cloudflare deployment
workflows below serve the MCP, Docs MCP, and Games API Workers; CLI release and docs
workflows are listed in the [CLI guide](../cli/README.md).

`pnpm build` builds the MCP workspace; `pnpm build:cli` builds the imported CLI
and docs when `SENTRY_CLIENT_ID` is available.

## Workflows

### test.yml

Runs on pushes to `main` and release branches, pull requests, and merge queue
entries. Discovery
reads pnpm workspace projects and their package scripts. Pull requests check
changed projects, their workspace consumers, and semantic dependencies (the CLI
docs depend on `sentry`). Root-level changes and pushes check every enabled
project. Merge queue entries select no projects; the quality job typechecks,
builds, and policy-checks the whole workspace instead. Each project has its own
build, lint, typecheck, test, policy, and E2E steps when those scripts exist. The always-present `test` job checks
discovery, installation, repository quality, and every selected project.
It is the required status check for `main` and `release/**`, so no other
job may use the check name `test`: GitHub would accept that check in its place.
Package-specific checks and exceptions live in `package.json#sentryCi`; see
[Package CI checks](#package-ci-checks). The standalone smoke-test suite remains
in its own workflow.

### deploy.yml

Runs after a successful `Test` push run on `main`. Checks out the tested commit
and requires that it is still the tip of `main`. Builds once, records the active
production version, and uploads one new version of `sentry-mcp` from Vite's
generated Worker config and `dist/client` assets. The source `public` directory
does not contain the built SPA's `index.html`. It stages the candidate at 0%
alongside the old version at 100%, then runs smoke tests through the production
route with a version override on every request. The version endpoint confirms
the override reaches the candidate. Only then does it promote the tested
version to 100% and repeat the smoke tests. On failure,
it restores the exact captured prior version only if the live deployments still
belong to this run.

Cloudflare can list the previous deployment first for a few seconds after a
deploy succeeds, so every check that follows a deploy re-reads the deployment
list for up to 30 seconds. Recovery fails rather than passing when Wrangler
staged a candidate that Cloudflare never lists. A leftover stage (one version
at 100%, the candidate at 0%) counts as its 100% version, so the next
deployment can replace it. Failure messages name the check that failed.

The edge can also run the previous version for a while after the API lists a
deployment, and servers switch at different times. Before each smoke test, the
workflow sends 10 concurrent requests to `/_health/version` per round, until
every request returns the candidate three rounds in a row, for up to 3 minutes.

### deploy-docs-mcp.yml

Uses the same successful `Test` push gate, tested `main` revision, and protected
`production` secrets to deploy the existing private `docs-mcp` Worker. It uploads
without moving traffic, checks that production is unchanged, activates the exact
version, and verifies its ID, ownership marker, and 100% traffic in Cloudflare.
It preserves runtime variables and secrets and keeps public URLs disabled.
Private service-binding functionality must be checked through a real consumer.
Disconnect the old Init Workers Builds connection before merging this workflow
for its first deployment. See the [Docs MCP cutover guide](../../apps/docs-mcp/README.md#deployment-ownership).

### deploy-games-api.yml

Uses the same successful `Test` push gate and tested `main` revision to deploy
the public `sentry-games-api` Worker. It runs on the Sentry Internal Cloudflare
account, so it reads `GAMES_API_CLOUDFLARE_API_TOKEN` and
`GAMES_API_CLOUDFLARE_ACCOUNT_ID` from `production` instead of the MCP
credentials. It keeps runtime variables and secrets, then requests the public
leaderboard until it returns `200`. See the
[Games API README](../../apps/games-api/README.md#deployment-ownership).

### recover-cloudflare-deployment.yml

Manual `workflow_dispatch` recovery accepts a deployment run ID and attempt.
It runs trusted current-`main` code in the protected `production` environment,
checks the completed source run, and derives the prior version from contiguous
run-owned Cloudflare deployment history. It refuses an intervening deployment,
split or ambiguous traffic, or a marker mismatch. A successful restore is
verified against Cloudflare and the live Worker. Recovery never builds or
deploys source code from the old run. The first restored version may predate
`/_health/version`; in that case, Cloudflare's active-version check and the
functional smoke tests verify recovery while the version-route test accepts
only its 404 response. When the route exists, the smoke test compares its
version ID with the restored version.

### migrate-cloudflare-token.yml

Moves the Cloudflare API token from a repository secret into the protected
`production` environment. Only `main` in the Toolkit repository can run it.
Copy and removal are separate dispatches so a normal production deployment can
prove that the environment copy works before the repository copy is deleted.

### eval.yml

Runs evaluation tests against the MCP server. `scripts/sentry-evals.mjs` then
uploads the results to [Sentry Evals](https://evals.sentry.dev) as one run of
the `sentry-mcp` dataset, tagged with the PR or commit. It needs the
`SENTRY_EVALS_API_KEY` secret; without it, as on fork PRs, the upload is
skipped.

### pr-risk-jev.yml

Classifies PR risk with Jev and publishes one `risk: low`, `risk: medium`, or
`risk: high` label. Runs when a non-draft PR is opened, updated with a push,
reopened, marked ready for review, or edited. Manual dispatch accepts a PR number
and also supports drafts.

The pinned risk Action reads PR metadata and Git diffs without checking out or
executing PR code. Labels are only published for the analyzed revision; unrelated
labels are preserved. An unchanged classification makes no label changes.
If a current-revision analysis fails, previous risk labels
are cleared and the PR stays unclassified. Results are retained as workflow
artifacts for 30 days.

### pr-risk-labels-test.yml

Runs the label publisher's regression tests when its workflow or tests change.
Covers label replacement, stale revisions, failed classifications, and concurrent
label creation.

### bump-sentry-api.yml

Keeps one PR that pins the catalog's `@sentry/api` to its newest npm release, on
the `bot/bump-sentry-api` branch, and updates the package's
`minimumReleaseAgeExclude` entry so the fresh release installs. `test.yml` runs
on that PR, so the CLI, MCP and shared packages are checked against each release
that getsentry/sentry publishes.

getsentry/sentry dispatches it once npm serves each `api@` release, and it also
runs daily as a fallback. It calls getsentry/sentry's reusable
[`bump-sentry-api-consumer.yml`](https://github.com/getsentry/sentry/blob/master/.github/workflows/bump-sentry-api-consumer.yml)
in `rolling-pr` mode, whose script documents the behavior. The release bot's
token opens the PR, because a PR opened with `github.token` does not start other
workflows.

- With no open bump PR, it opens one.
- When a newer release ships while the PR is open, it rebuilds the branch from
  main with that version, force-pushes it, and retitles the PR. It never opens a
  second one.
- The branch belongs to the bump. If someone pushes their own commit to it, the
  bump stops updating the PR and logs a warning, so the commit is not lost.
  Merging main into the branch, such as with "Update branch", doesn't count.
  Rebase it onto the new release by hand, or close it and let the next run open
  a fresh PR.
- The PR is never merged automatically.

### regenerate-platform-setup.yml

Keeps one PR with the regenerated platform setup data, which the MCP
`create_project` tool and `sentry project create` share from
`packages/toolkit-core/src/project-setup-platforms.json`, on the
`bot/regenerate-platform-setup` branch. It runs daily and on manual dispatch
from `main`, runs `pnpm --filter @sentry/mcp-core run generate-platform-setup`,
and hands the result to `scripts/platform-setup-pr.mjs`. The release bot's
token pushes the branch and opens the PR, so `test.yml` runs on it.

- When the generated data matches `main`, or matches the open PR, it does
  nothing.
- With no open PR, it commits the data on a branch from `main`, force-pushes
  it, and opens a PR. A leftover branch from a closed PR is overwritten.
- When the open PR has older data, or its branch has no data file at the
  current path, it rebuilds the branch from `main` and force-pushes it. It
  never opens a second PR, and commits pushed to the branch by hand are lost.
- The PR is never merged automatically.

### release.yml and build.yml

`release.yml` prepares a release of one package with Craft. Its `product`
choice is a directory under `packages/`, such as `cli`, `http`, or `logger`.
GitHub cannot fill a choice from `.craft.yml`, so
`scripts/workflow-policy.test.mjs` fails when the options and the `packages/`
workspaces in `.craft.yml` differ.

`build.yml` builds the packages Craft releases, on `main` and on every release
branch. Its `changes` job runs `getsentry/craft/affected-workspaces`, which
picks the Craft workspaces whose changelog would list the commit and every
workspace that depends on a package it changes. A push compares against the
branch's previous head, and a new release branch against `main`. A file
outside every package, such as under `docs/` or `.github/`, a manual run, or a
force push builds everything. `scripts/build-scope.mjs` then splits the picked
workspaces into the CLI and npm libraries.

The CLI ships platform binaries, a Homebrew formula, the docs site, and
`@sentry/mcp-server` along with its npm package, and sets its own artifact
provider, with named artifacts from this workflow. Its jobs run when
`packages/cli` or one of its changelog's `includePaths` is picked. Every other
Craft workspace is an npm library: `build-libraries` builds and packs the
picked ones with `scripts/pack-npm-libraries.mjs` and uploads them as the
artifact named after the commit, where Craft's default artifact provider reads
them. On release branches, both npm jobs sign every tarball with
`getsentry/craft/attest-npm`, so its npm provenance points at this
repository's build rather than getsentry/publish, and upload each
`<tarball>.sigstore` next to its tarball. `test.yml` runs the tests on the
same commits.

To publish another package from `packages/`, add its directory name to the
`packages/{...}` workspace key in `.craft.yml` and to `release.yml`'s
`product` options.

## Package CI checks

Add a check for one workspace package to that package's `package.json`, not to
a new workflow. `scripts/ci-projects.mjs` reads each package's scripts and its
`sentryCi` object, and `test.yml` runs the result for every pull request that
changes the package or one of its workspace dependencies. A path-filtered
workflow for one package duplicates that selection and is not a required check.

Each step runs a package script. Without a `sentryCi` override, the first
script that exists is used:

| Field        | Default scripts                | Notes                                                                                      |
| ------------ | ------------------------------ | ------------------------------------------------------------------------------------------ |
| `prepare`    | `ci:prepare`                   | Runs before the build.                                                                     |
| `build`      | `build`                        |                                                                                            |
| `lint`       | `lint`                         |                                                                                            |
| `typecheck`  | `typecheck`, `tsc`, `check`    |                                                                                            |
| `test`       | `test:ci`, `test:unit`, `test` |                                                                                            |
| `policy`     | `ci:policy`                    |                                                                                            |
| `e2e`        | `ci:e2e`, `test:e2e`           | Runs on Node 24 after the other steps.                                                     |
| `npmRuntime` | none                           | Runs the script, packs the package, and runs its binary on Node 20, 22, and 24 and on Bun. |

For a package with Vitest, the job also repeats the test files a pull request
adds or changes with `scripts/repeat-tests.mjs`, to find flaky tests. It stops
at the first failure, after 10 runs, or after 5 minutes, and leaves out E2E
tests. It runs even when lint, typecheck, or the tests fail.

Set a field to a script name to override it, or to `false` to skip it. The
other fields are:

- `coverage`, `junit`: report paths the job verifies, or `false`.
- `dependencies`: extra workspace packages whose changes select this one.
- `enabled`: `false` removes the package from the matrix.
- `roles`: names that `node scripts/ci-projects.mjs --roles NAME` resolves to
  the package name and path, so a specialized workflow need not hard-code them.

The `npmRuntime` job also packs and installs the package's one workspace
optional dependency, such as the CLI's `@sentry/cli-sqlite-wasm`, so a version
the registry doesn't have yet still installs.

For example, `@sentry/logger` checks its packed tarball from a clean consumer
project:

```json
{
  "sentryCi": { "e2e": "test:package" },
  "scripts": { "test:package": "bash test/package/check.sh" }
}
```

A new workflow fits only when the matrix job cannot run the check: another
operating system, a deployment, secrets, or pull request comments and labels.
`scripts/workflow-policy.test.mjs` fails for a workflow that runs on pull
requests unless its list names that workflow and the reason.

## Required Secrets

The `production` environment is restricted to `main` and holds:

- **`CLOUDFLARE_API_TOKEN`** - Cloudflare API token with Workers deployment permissions

During migration, the same name also exists as a repository secret. A temporary
`CLOUDFLARE_MIGRATION_PAT` environment secret gives the migration workflow
permission to write environment secrets and delete the repository copy. The
workflow deletes this PAT secret after successful cleanup.

Other configuration:

- **`CLOUDFLARE_ACCOUNT_ID`** - ID of the account owning the Workers
- **`SENTRY_AUTH_TOKEN`** - For Sentry release tracking
- **`SENTRY_CLIENT_SECRET`** - Sentry OAuth client secret
- **`COOKIE_SECRET`** - Session cookie encryption secret
- **`OPENAI_API_KEY`** - For AI-powered search features
- **`AI_GATEWAY_API_KEY`** - Vercel AI Gateway key for Jev PR risk classification

## Deployment Architecture

### Workers

- **`sentry-mcp`** - Production worker at `https://mcp.sentry.dev`
- The candidate is tested on the production Worker at 0% traffic before promotion.

### Resource Isolation

The existing canary Worker has separate resources; exact-version rollout does
not deploy it. The production candidate uses the production bindings:

| Resource         | Production                         | Canary                             |
| ---------------- | ---------------------------------- | ---------------------------------- |
| KV Namespace     | `8dd5e9bafe1945298e2d5ca3b408a553` | `a3fe0d23b2d34416930e284362a88a3b` |
| Rate Limiter IDs | `1001`, `1002`, `1003`, `1004`     | `2001`, `2002`, `2003`, `2004`     |
| Wrangler Config  | `wrangler.jsonc`                   | `wrangler.canary.jsonc`            |

### Deployment Flow

The workflow never deploys an untested revision or a stale `main` commit.
When `main` has advanced past the tested commit before the deploy starts, the
deploy job is skipped, not failed; the newer commit's `Test` run deploys it.
If `main` advances after that check, the deploy job's own revision checks fail it.
Failure to identify the prior active version, verify deployment ownership, or
confirm the restored version fails the job rather than guessing a recovery.

Every traffic change goes through `deployVersions()` in
`scripts/cloudflare-deployment.mjs`. Cloudflare can answer 404 (code 100146)
for a version for a few seconds after `wrangler versions upload`, and
`wrangler versions deploy` fails on that read. `deployVersions()` waits until
Cloudflare serves each version by ID on three reads in a row, then deploys. It
gives up after 60 seconds, before any traffic moves, so a version that never
appears fails the job instead of holding the deploy queue.
`scripts/deploy-workflow.test.mjs` fails any workflow that calls
`wrangler versions deploy` directly.

## Manual Deployment

Manual dispatch cannot deploy a new revision. Use a reviewed change and its
passing `Test` run to deploy. For the main `sentry-mcp` Worker, restore an owned
deployment after its runner has stopped by dispatching `Recover Cloudflare
Deployment` from `main` with the failed deployment run ID and attempt. Verify
the active Cloudflare version and live smoke-test result; if ownership has
changed, investigate rather than retrying against mutable history. This recovery
workflow does not target Docs MCP. Never run bare `wrangler rollback`.

## Cloudflare token migration

1. Merge the reviewed migration workflow into `main`. Create a fine-grained PAT
   for `getsentry/toolkit` with repository **Secrets: read/write** permission.
   Store it as `CLOUDFLARE_MIGRATION_PAT` in the protected `production`
   environment. Never pass the PAT in a workflow input or command argument.
2. Dispatch `Move Cloudflare token to production environment` on `main` with
   `operation=copy`. Confirm success and check that `CLOUDFLARE_API_TOKEN`
   appears in both repository and `production` environment secret-name lists.
3. Wait for a normal `Test` push on `main` to trigger `Deploy to Cloudflare`.
   Confirm that the deployment passed canary and production smoke tests and
   served the intended revision. Record its workflow run ID; its start time
   must be after the environment secret was copied.
4. Dispatch the migration workflow again on `main` with `operation=remove` and
   that successful deployment run ID. The workflow checks the run's identity,
   result, timing, and successful canary and production deployment and smoke-test
   steps, then deletes the repository-scoped Cloudflare token.
   Check that only the environment copy remains and the temporary PAT secret
   has been removed. Revoke the PAT after use.

If a step fails, keep the repository copy until a successful post-copy
deployment has been verified. Never print either credential while diagnosing
the failure.

## Troubleshooting

1. **Authentication failed** - Check `CLOUDFLARE_API_TOKEN` permissions
2. **Build failures** - Review TypeScript/build logs
3. **Smoke test failures** - Check worker logs in Cloudflare dashboard
