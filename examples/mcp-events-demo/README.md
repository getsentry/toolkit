# MCP Events demo: user feedback to Claude Code

A user sends feedback for a release. Sentry turns it into a feedback issue.
The Sentry MCP server, in experimental mode, offers it as an MCP Events
(`feedback.created`) occurrence. Claude Code is subscribed and wakes up on it,
then uses the server's tools to read the release's telemetry.

```
send-feedback.mjs ─▶ getsentry/sentry devserver ◀─ issue search every 5s ─ sentry mcp --experimental ─ stdio, MCP 2026-07-28 ─▶ Claude Code
```

Everything runs against a real Sentry: a local getsentry/sentry devserver by
default, or a box or sentry.io. Nothing goes through `sentry local`.

No webhooks or integrations: the server checks Sentry's issue search itself
and pushes new matches on an `events/stream` (or answers `events/poll`). See
[MCP Events](../../docs/mcp/events.md) for the event types and their arguments.

## 1. Build the server

From the root of this checkout:

```bash
pnpm install
pnpm --filter sentry run bundle
```

This writes `packages/cli/dist/bin.cjs`. Use the bundle rather than running
from source: Claude Code skips the newer protocol for a stdio server that takes
more than 3 seconds to start.

## 2. Start a Sentry devserver

In your getsentry/sentry checkout, with a working dev environment
(`devenv sync`):

1. Set `SENTRY_USE_RELAY = True` in `~/.sentry/sentry.conf.py`.
2. Start the services with the ingest mode that includes the feedback
   consumer:

   ```bash
   devservices up --mode ingest-all
   ```

   The plain `ingest` mode does not run `ingest-feedback-events`, so feedback
   would reach Relay and Kafka but never become an issue.

3. Start the devserver:

   ```bash
   devservices serve
   ```

Sentry is now at `http://dev.getsentry.net:8000`, with the `sentry`
organization and the `admin@sentry.io` / `admin` superuser. Sign in and create
a personal auth token (User Settings → Personal Tokens) with `org:read`,
`team:read`, `project:read`, `project:write` and `event:read`.

On a box, `box serve <name>` runs the same devserver; use the box's Sentry URL
below. For sentry.io, leave `SENTRY_URL` unset.

## 3. Create the demo project

```bash
cd examples/mcp-events-demo
export SENTRY_URL=http://dev.getsentry.net:8000 SENTRY_AUTH_TOKEN=<token> SENTRY_ORG=sentry
eval "$(node setup-project.mjs)"
```

This creates (or reuses) `checkout-demo` and exports `SENTRY_PROJECT`,
`SENTRY_DSN` and `SENTRY_RELEASE=demo@1.0.0`.

## 4. Check the pipeline without Claude

In one terminal:

```bash
node check-events.mjs -- node ../../packages/cli/dist/bin.cjs mcp --experimental
```

It prints `protocol: 2026-07-28`, the two event types, then waits. In another
terminal, with the same exports:

```bash
node send-feedback.mjs "I tapped Place order and nothing happened."
```

Within a few seconds of Sentry creating the issue, the first terminal prints a
`feedback.created` event. `send-feedback.mjs` also sends an error from the same
release and links the feedback to it. If no event arrives, open the project's
User Feedback page in the devserver: if the feedback isn't there either,
ingestion is the problem, not the server. Check that `ingest-feedback-events`
is running (`devservices status`) and look for errors in the devserver's
`.artifacts/dev.log`. Add `--poll` to `check-events.mjs` to test poll
delivery instead of push.

## 5. Run it in Claude Code

Claude Code needs v2.1.345 or later, a claude.ai sign-in on Pro, Max or Ultra,
an interactive terminal session, and a model that supports auto mode. See
[Subscribe to events from an MCP server](https://code.claude.com/docs/en/mcp#subscribe-to-events-from-an-mcp-server).

Copy `mcp.json.example` to `.mcp.json` in the directory you start Claude from,
and fill in the absolute path to this checkout, `SENTRY_URL` and the token.
Then:

```bash
CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1 MCP_PROTOCOL_NEGOTIATION=auto claude
```

`MCP_PROTOCOL_NEGOTIATION=auto` makes Claude Code ask the server about the
newer protocol even if it skipped it recently. Run `/mcp`: the
`sentry-events` server should show a **Protocol** row. If Claude has no tool
for events, also set `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=0`.

Ask Claude to subscribe, and approve the prompt:

> Subscribe to feedback.created from sentry-events with organizationSlug
> `sentry`, projectSlug `checkout-demo` and release `demo@1.0.0`. When feedback
> arrives, investigate it: open the feedback and the error it links to, check
> other issues first seen in demo@1.0.0, and write a short triage note with
> what the user hit, the likely cause and how many users are affected. Don't
> change anything in Sentry.

Then send feedback again with `node send-feedback.mjs "..."` and watch Claude
pick it up. To stop, ask Claude to unsubscribe, or select the subscription in
`/tasks` and press `x`.

Feedback text is written by end users and reaches the model as event data.
Keep the session's permissions read-only for the demo.
