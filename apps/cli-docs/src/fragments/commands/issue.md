

## Context recovery

If auto-detection cannot find a project and your account can reach exactly one
organization, `issue list` lists that organization's issues, the same as
`sentry issue list <org>/`.

With several organizations, authenticated non-interactive runs show
one copyable retry example and compact lists of other available organizations
and `org/project` targets. Choose the project that matches your task; the retry
keeps your query, period, limit, sort, and output flags. Navigation keywords such as `--cursor next`
become `--cursor first` because the chosen project may have no saved pagination state;
raw API cursors are preserved. Suggestions are a bounded sample, with one
`sentry project list` example to discover other projects. Showing suggestions
does not save defaults.

## Search syntax

`substatus:[regressed,escalating]` works like `status:[…]`. Run separate queries
for terms that an in-list can't express.

## Magic selectors

Use `@latest` and `@most_frequent` to target issues without knowing their ID.

## Sentry Local

`issue list`, `issue view`, and `issue events` read the errors that Sentry Local
captured when the organization is `@local`, with no login. Sentry Local groups
them itself, so its issues can differ from Sentry's: see
[Issues](../local/#issues).

## Common mistakes

- **Don't use the issue command name as an issue prefix** — `sentry issue explain issue-1` is parsed as project `issue` + suffix `1`. Use a real project prefix: `sentry issue explain FRONT-1` or a numeric ID: `sentry issue explain 123456789`.
- **Issue short IDs use uppercase prefixes** — `CLI-G`, not `cli-g`. The CLI tolerates lowercase input in most commands, but agents should prefer the canonical form.
- **`org/project` targets use slugs, not numeric IDs** — `sentry issue list my-org/6775615880` fails when `6775615880` is a project ID copied from a URL. Run `sentry project list my-org/` to find the slug (e.g. `frontend`).
- **Prefer auto-detect over guessing slugs** — omit the target when possible; the CLI resolves org/project from DSNs, `.env` files, and your working directory.

## Inspect tag distributions

After opening an issue, compare which releases, servers, or browsers account for
its events. `issue view` shows tags on the latest event; `issue tags` aggregates
across the issue's retained events.

Human output shows any remainder as "Other values (not shown)". Retention limits
apply, so the total can differ from the issue's lifetime event count. Use
`issue events` when you need filtered event records. For example, after
identifying a release, inspect recent events with
`sentry issue events FRONT-ABC --query 'release:1.2.3' --period 7d`.

In JSON, values and counts may be `null`; missing data is not zero. The latest
event may not have every tag that earlier events used. A tag with no retained
values, or an unknown environment, can return a not-found error.

## Short IDs and organizations

Full short IDs such as `FRONT-ABC` use your configured organization: `SENTRY_ORG`,
then `.sentryclirc`, then the default set with `sentry cli defaults org`. The lookup
stays within that organization. To select another organization, include it
explicitly, as in `sentry issue view my-org/FRONT-ABC`.

Project aliases such as `f-abc` keep the organization associated with the alias.
Without a configured organization, the CLI uses a matching detected project or
searches your accessible organizations. If the short ID matches in multiple
organizations, specify the organization explicitly.

## JSON output

`--json` returns the issue fields at the top level plus the latest event under
`event`, the resolved `org` slug, related `replayIds`, and `trace` context.
Prefer this over the human output when parsing programmatically. One issue ID
still returns a single object; multiple IDs return an array of those objects.

In the `--json` output, the latest event's data lives under
`event.entries[]`, each tagged with a `type` (`"exception"`, `"request"`,
`"breadcrumbs"`, …) and a `data` payload — not as top-level `event.request` /
`event.exception` keys.

With `--json`, `issue explain` returns an array with one object per issue,
containing `issue`, `org`, `issueId`, and `rootCauses`, even for one issue.
`--fields` selects from each object, such as `--fields issue,rootCauses.description`.

## Seer AI plans

`sentry issue plan` also needs Seer AI enabled for your organization.

## Resolving in a release

:::note[How `@commit` auto-detects]
`--in @commit` reads `HEAD` and the `origin` remote, parses the remote as
`owner/repo`, then looks it up in your org's Sentry repositories (cached
locally for 7 days). If any step fails, the command stops with a clear
error pointing you at `--in @commit:<repo>@<sha>` or `sentry repo list <org>/`
— no silent fallback to a different resolution mode.
:::

## Archiving issues

Archive an issue to suppress alerts. Without `--until`, the issue is archived
forever. Use `--until` to set a condition for automatic unarchival.

:::tip[`--until` syntax reference]
| Format | Meaning |
|--------|---------|
| `auto` | Unarchive on event frequency spike (recommended) |
| `30m`, `1h`, `7d`, `1w` | Duration (minutes, hours, days, weeks) |
| `2026-05-15` | Absolute date (computed as time delta) |
| `10x` or `10events` | After 10 more events |
| `10u` or `10users` | After 10 more users affected |
| `10x/5m` | 10 events within 5 minutes |
| `10users/2hours` | 10 users within 2 hours |
| *(omitted)* | Archive forever |
:::

## Linking external issues

Linking requires a Sentry version with native issue URL resolution and guarded
Sentry App callbacks; older self-hosted versions may require an upgrade.
Native integrations include GitHub, GitHub Enterprise, Jira, Jira Server,
GitLab, Bitbucket, and Azure DevOps. Linear uses its installed Sentry App.
Sentry resolves native issue URLs through the selected integration; the remote
issue must be visible to that installation.
Use `--integration <id>` if more than one native integration matches the URL.
Other Sentry Apps require `--app <slug>` and must expose an issue-link form;
additional required form values can be supplied with `--field name=value`.
For other Apps, an issue select can be supplied by exact ID or label with
`--field`, for example `--app custom --field task_id=123`. Sentry checks
that the app's callback identifies the requested URL before saving the association.

`--dry-run` discovers the integration and prepares the link without submitting a
write. The provider validates the remote issue when the link is submitted.
An existing matching link succeeds with `changed: false`. A Sentry App that
already links this issue to a different resource must be unlinked first.
App callbacks must return the exact supplied URL; use the issue URL copied from
the tracker, including its title suffix. A mismatch fails without saving the link.

GitHub and GitHub Enterprise pull requests are stored as external references.
Their `/pull/NUMBER` and `/issues/NUMBER` URLs identify the same resource for
duplicate detection and unlinking. Linking a PR does not mark it as a fix or
resolve the Sentry issue.

Linking does not link a commit. Existing integration status-sync settings
continue to apply after linking.

### Link permissions

The default OAuth login includes the scopes that linking needs. If an older OAuth
session lacks them, the CLI offers reauthorization after a permission error.
Use `sentry auth login` to request the current default scopes. Environment tokens must
be updated separately.

## Unlinking external issues

Use `--yes` for non-interactive execution. `--dry-run` shows whether the link
exists without removing it. If the association is already absent, the command
succeeds with `changed: false`.

Unlink matches the URL against stored associations and sends Sentry's internal
link ID to the existing DELETE endpoint. It does not require fetching the ticket
from the remote tracker, so a deleted remote ticket can still be unlinked.
For a custom Sentry App, select it with `--app <slug>`; unlink does not require
the app to expose a link form. Use `--integration <id>` to disambiguate native
integration links.

### Unlink permissions

The organization's “Let Members Delete Events” setting does not restrict
unlinking on updated Sentry versions.

Granting a token more scopes does not override project-access policy.
