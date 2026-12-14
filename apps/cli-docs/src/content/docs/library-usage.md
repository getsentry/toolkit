---
title: Library Usage
description: Use the Sentry CLI programmatically in Node.js
---

The Sentry CLI can be used as a JavaScript/TypeScript library, running commands
in-process without spawning a subprocess. This is useful for AI coding agents,
build tools, CI scripts, and other tools that want structured Sentry data.

## Installation

```bash
npm install sentry
```

## Quick Start

```typescript
import createSentrySDK from "sentry";

const sdk = createSentrySDK({ token: "sntrys_..." });

// Typed methods for every CLI command
const orgs = await sdk.org.list();
const issues = await sdk.issue.list({ orgProject: "acme/frontend", limit: 5 });
```

## Typed SDK

`createSentrySDK()` returns an object with typed methods for **every** CLI command,
organized by the CLI route hierarchy:

```typescript
import createSentrySDK from "sentry";

const sdk = createSentrySDK({ token: "sntrys_..." });
```

Commands and groups with a dash in their name also have a camelCase name, so
`sdk.release.setCommits` is the same method as `sdk.release["set-commits"]`,
and `sdk.debugFiles` is the same group as `sdk["debug-files"]`.

### Organizations

```typescript
const orgs = await sdk.org.list();
const org = await sdk.org.view({ org: "acme" });
```

### Projects

```typescript
const projects = await sdk.project.list({ orgProject: "acme/" });
const project = await sdk.project.view({ orgProject: "acme/frontend" });
```

### Issues

```typescript
const issues = await sdk.issue.list({
  orgProject: "acme/frontend",
  limit: 10,
  query: "is:unresolved",
  sort: "date",
});

const issue = await sdk.issue.view({}, "ACME-123");
```

### Events, Traces, Spans

```typescript
const event = await sdk.event.view({}, "abc123...");

const traces = await sdk.trace.list({ orgProject: "acme/frontend" });
const trace = await sdk.trace.view({}, "abc123...");

const spans = await sdk.span.list({}, "acme/frontend");
```

### Dashboards

```typescript
const dashboards = await sdk.dashboard.list({}, "acme/");
const dashboard = await sdk.dashboard.view({}, "acme/", "my-dashboard");

// Nested widget commands
await sdk.dashboard.widget.add(
  { display: "line", query: ["count"] },
  "acme/", "my-dashboard", "Errors over time"
);
```

### Teams

```typescript
const teams = await sdk.team.list({ orgProject: "acme/" });
```

### Authentication

```typescript
await sdk.auth.login();
await sdk.auth.status();
const whoami = await sdk.auth.whoami();
```

The typed SDK invokes command handlers directly — bypassing CLI string parsing
for zero overhead beyond the command's own logic.

## Escape Hatch: `run()`

For commands not easily expressed through the typed API, or when you want to
pass raw CLI flags, use `sdk.run()`:

<!-- GENERATED:START sdk-run-examples -->
```typescript
// Run any CLI command — returns parsed JSON by default
const version = await sdk.run("--version");
// Show only unresolved issues
const issues = await sdk.run("issue", "list", "my-org/frontend", "--query", "is:unresolved");
// Help text for a command group
const help = await sdk.run("help", "issue");
```
<!-- GENERATED:END sdk-run-examples -->

## Version and executable path

`getVersion()` returns the installed `sentry` package version, and `getPath()`
returns the absolute path to its `sentry` executable. Both are also available
as `createSentrySDK.getVersion()` and `createSentrySDK.getPath()`, matching
v3's static `SentryCli` methods.

```typescript
import { execFileSync } from "node:child_process";
import { getPath, getVersion } from "sentry";

console.log(getVersion());
// The executable is a Node.js script, so run it with Node.js on every platform
execFileSync(process.execPath, [getPath(), "--version"]);
```

## Authentication

The `token` option provides an auth token for the current invocation. When
omitted, it falls back to stored credentials and environment variables:

1. `token` option (highest priority)
2. Stored OAuth token from `sentry auth login` (if not expired)
3. `SENTRY_AUTH_TOKEN` environment variable
4. `SENTRY_TOKEN` environment variable

Set `SENTRY_FORCE_ENV_TOKEN=1` to make environment variable tokens take priority over stored OAuth.

```typescript
// Explicit token
const sdk = createSentrySDK({ token: "sntrys_..." });

// Or set the env var — it's picked up automatically
process.env.SENTRY_AUTH_TOKEN = "sntrys_...";
const sdk = createSentrySDK();
```

## Options

All options are optional. Pass them when creating the SDK:

```typescript
const sdk = createSentrySDK({ token: "...", text: true, cwd: "/my/project" });
```

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `token` | `string` | Auto-detected | Auth token for this invocation |
| `url` | `string` | `sentry.io` | Sentry instance URL for self-hosted |
| `org` | `string` | Auto-detected | Organization slug; also a limit while `limitToTarget` is on |
| `project` | `string` | Auto-detected | Project slug; also a limit while `limitToTarget` is on |
| `limitToTarget` | `boolean` | `true` | Refuse any request outside `org` and `project`, including what an ID alone names (`12345`, `@latest`, an event ID). With a `project`, requests the CLI has no rule for, such as organization-wide writes, are refused too; read-only organization metadata, such as DSN lookups, stays allowed. Set `false` to use `org` and `project` only as defaults |
| `text` | `boolean` | `false` | Return human-readable text instead of parsed JSON (`run()` only) |
| `cwd` | `string` | `process.cwd()` | Working directory for DSN auto-detection |
| `headers` | `Record<string, string>` | — | Extra HTTP headers for self-hosted instances behind a reverse proxy (same as [`SENTRY_CUSTOM_HEADERS`](../configuration/#sentry_custom_headers)); ignored for sentry.io |
| `env` | `Record<string, string \| undefined>` | `process.env` | Environment each invocation starts from; pass `{}` to ignore `process.env` |
| `persist` | `boolean` | `false` | Write local state like the CLI does; see [Persistence](#persistence) |
| `signal` | `AbortSignal` | — | Abort signal for cancelling streaming commands |

## Return Values

Typed SDK methods return **parsed JavaScript objects** with zero serialization
overhead (via zero-copy capture). The `run()` escape hatch returns parsed JSON
by default, or a trimmed string for commands without JSON support.

```typescript
// Typed methods → typed return
const org = await sdk.org.view({ org: "acme" });
// OrgViewResult type with known fields

// run() → parsed JSON or string
const version = await sdk.run("--version");
// "sentry 0.21.0"
```

A list method returns what its command prints with `--json`: a page
(`ListEnvelope<Item>`, with `data`, `hasMore`, `hasPrev`, and `nextCursor`), a
flat array of items, or either one, depending on the command and its target.
Its result type says which, and `<Command>Item` types one item:

```typescript
const result = await sdk.issue.list({ orgProject: "acme/", limit: 10 });
// IssueListResult = ListEnvelope<IssueListItem> | IssueListItem[]
const issues = Array.isArray(result) ? result : result.data;
const nextCursor = Array.isArray(result) ? undefined : result.nextCursor;
```

## Error Handling

Commands that fail throw a `SentryError`:

```typescript
import createSentrySDK, { SentryError } from "sentry";

const sdk = createSentrySDK();

try {
  await sdk.issue.view({}, "NONEXISTENT-1");
} catch (err) {
  if (err instanceof SentryError) {
    console.error(err.message);   // Clean error message (no ANSI codes)
    console.error(err.exitCode);  // Non-zero exit code
    console.error(err.stderr);    // Raw stderr output
  }
}
```

## Environment Isolation

The library never mutates `process.env`. Each invocation creates an isolated
copy of the environment. This means:

- Your application's env vars are never touched
- Multiple sequential calls are safe
- Auth tokens passed via `token` don't leak to subsequent calls

:::note
Concurrent calls are not supported in the current version.
Calls should be sequential (awaited one at a time).
:::

## Persistence

By default the SDK reads what the CLI stored, but writes nothing. Calls use
stored logins and defaults from a `sentry auth login` on the same machine, and
`.sentryclirc` files, but don't create or change `cli.db`, and the response
cache and version check are off. When there's no `cli.db`, or it can't be
opened, calls run without it.

Pass `persist: true` to write local state the way the CLI does:

```typescript
const sdk = createSentrySDK({ persist: true });
```

Without it, list commands reject `cursor: "next"` and `"prev"`, since the
saved cursor stack isn't kept. Pass back the `nextCursor` from the previous
result instead.

On a server, pass a `token`, and an `env` with only what the call needs so
the server's own environment (such as a `SENTRY_DSN`) doesn't change which
org and project a command targets:

```typescript
const sdk = createSentrySDK({
  token: "sntrys_...",
  env: { SENTRY_CLI_NO_TELEMETRY: "1" },
});
```

## Comparison with Subprocess

| | Library (`createSentrySDK()`) | Subprocess (`child_process`) |
|---|---|---|
| **Startup** | ~0ms (in-process) | ~200ms (process spawn + init) |
| **Output** | Parsed object (zero-copy) | String (needs JSON.parse) |
| **Errors** | `SentryError` with typed fields | Exit code + stderr string |
| **Auth** | `token` option or env vars | Env vars only |
| **Node.js** | >=20 required | Any version |

## Requirements

- **Node.js >= 20**. On Node.js 22.15+ the built-in `node:sqlite` module is used; on Node.js 20–22.14 the CLI falls back to a WASM SQLite driver from the optional `@sentry/cli-sqlite-wasm` dependency, which npm and pnpm install only on those versions, so no native module or extra install step is required. An install made on Node.js 22.15+ (such as a shared global install, an `npx` cache, or a project whose build tool runs an older Node.js) doesn't have the driver. Without it, commands that only need an auth token from `SENTRY_AUTH_TOKEN` still run, without caching; commands that save state, such as `sentry auth login`, fail with exit code 20. Install again on the older Node.js to get the driver.

:::caution
The WASM SQLite fallback (Node.js 20–22.14) does not support [WAL mode](https://www.sqlite.org/wal.html), so concurrent access from multiple processes is slower and its local cache reads/writes are less efficient. For the best performance and reliability we **strongly recommend** the [standalone binary](../getting-started/) (which bundles a modern runtime) or running on **Node.js 22.15+** so the native `node:sqlite` driver is used.
:::

## Streaming Commands

Two commands support real-time streaming: `log tail` and `dashboard view --refresh`.
`sdk.log.tail()` always returns an `AsyncIterable`; `dashboard view` returns one when you
pass `--refresh`. Other methods return a `Promise`:

```typescript
const sdk = createSentrySDK({ token: "sntrys_..." });

// Stream logs as they arrive (polls every 5 seconds)
for await (const log of sdk.log.tail({ interval: 5 }, "acme/backend")) {
  console.log(log);
}

// Auto-refresh dashboard (polls every 30 seconds)
for await (const snapshot of sdk.run("dashboard", "view", "123", "--refresh", "30")) {
  console.log(snapshot);
}

// Stop streaming by breaking out of the loop
for await (const log of sdk.log.tail()) {
  if (someCondition) break; // Streaming stops immediately
}
```

### Cancellation

`break` in a `for await...of` loop immediately signals the streaming command to stop.
You can also pass an `AbortSignal` via `SentryOptions` for programmatic cancellation:

```typescript
const controller = new AbortController();
const sdk = createSentrySDK({ token: "...", signal: controller.signal });

// Cancel after 30 seconds
setTimeout(() => controller.abort(), 30_000);

for await (const log of sdk.log.tail({ interval: 5 })) {
  console.log(log);
}
// Loop exits when signal fires
```

:::note
Concurrent streaming calls are not supported. Each streaming invocation
uses an isolated environment — only one can be active at a time.
:::
