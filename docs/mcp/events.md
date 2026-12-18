# MCP Events

The stdio server serves the [MCP Events extension](https://modelcontextprotocol.io/extensions/events/overview)
(SEP-3415, `io.modelcontextprotocol/events`, Beta) in experimental mode
(`sentry mcp --experimental`). A client subscribes to an event type and gets an
occurrence each time Sentry creates a matching issue, so an agent can react to
new user feedback or a new error without being asked.

The code is in `packages/mcp-core/src/events/`. The demo in
[`examples/mcp-events-demo`](../../examples/mcp-events-demo/README.md) runs it
end to end with Claude Code.

## Protocol

Events need protocol revision 2026-07-28. In experimental mode, `startStdio`
takes a server factory and the SDK's `serveStdio` picks the era from the
client's opening message: `server/discover` with the 2026-07-28 envelope gets a
server that advertises the extension, and a 2025 `initialize` still works as
before. Without `--experimental` the server keeps the 2025 handshake only.

The server implements `events/list`, `events/poll` and `events/stream`, as
custom request handlers, because the SDK does not implement the extension.
Webhook delivery (`events/subscribe`) is not offered: a local stdio server has
no callback URL it can reach.

## Event types

| Name               | Fires when                         | Release filter              |
| ------------------ | ---------------------------------- | --------------------------- |
| `feedback.created` | A user submits feedback (not spam) | `release:` the version      |
| `issue.created`    | Sentry creates a new error issue   | `firstRelease:` the version |

Both take the same arguments: `organizationSlug` (required), and optional
`projectSlug`, `release` and `environment`. A server started with
`--organization-slug` or `--project-slug` fills those in and rejects others.

Payloads are minimal: issue ID, short ID, link, project, `firstSeen`, and a
500-character preview of the feedback message, or the issue title. The agent
reads the rest with tools. Feedback messages are written by end users, and the
event description tells the model to treat them as data.

## Delivery and cursors

Sentry's issue search has no change feed, so the server checks it every 5
seconds for issues with `firstSeen` at or after the cursor's watermark, newest
first, up to 100. `events/poll` runs one check and answers with
`nextPollMs: 5000`. `events/stream` runs the check in a loop and pushes each
new issue as `notifications/events/event`, with a heartbeat every 30 seconds by
default, until the client cancels.

A cursor is a `firstSeen` watermark plus the IDs already delivered at that
exact timestamp, and `eventId` is the issue ID. A `null` cursor starts from
now. Replay goes back at most 7 days, or `maxAgeMs` when that is later, and a
cursor older than that comes back with `truncated: true`. A full page of 100
also sets `truncated`, because older matches may be missing. On a quiet check
the watermark moves up to 2 minutes behind now, so issues that search indexes
late are still found.

Each check runs with the credential that a tool call for the subscription's
organization would use, so the CLI's stored logins apply. After a 401 the
server refreshes that credential, as a tool call does, and checks once more.
If that still fails, or Sentry answers 403, the stream ends with
`notifications/events/terminated` (`Forbidden`). Other failed checks send
`notifications/events/error` and the stream keeps going.
