---
name: sentry-cli-wizard
version: 0.52.0-dev.0
description: Set up the Sentry SDK in your project interactively
requires:
  bins: ["sentry"]
  auth: true
---

# Wizard Commands

Set up the Sentry SDK in your project interactively

### `sentry wizard [<org>/<project>] [<integration>]`

Set up the Sentry SDK in your project interactively

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] [<integration>]` | &lt;org&gt;/&lt;project&gt; to set up (skips the project picker), then the integration (skips the integration picker) |

**Flags:**
- `-f, --force - Change a project with uncommitted changes without asking, and install the SDK even when the package manager's checks fail`
- `--app-target <value> - Xcode app target that SnapshotPreviews uses, instead of picking one (appleSnapshots only)`
- `--hosted-test-target <value> - Hosted XCTest target that renders the snapshots, instead of picking one (appleSnapshots only)`
- `--tracing - Turn tracing on (--no-tracing: off) instead of asking`
- `--replay - Turn Session Replay on (--no-replay: off) instead of asking`
- `--logs - Turn Logs on (--no-logs: off) instead of asking`
- `--profiling - Turn profiling on (--no-profiling: off) instead of asking`
- `--instrumentation-api - Trace loaders, actions and middleware with the Instrumentation API (--no-instrumentation-api: don't) instead of asking (reactRouter only)`
- `--example - Create an example page or component that sends a test error (--no-example: don't) instead of asking`

**Examples:**

```bash
# Pick an integration and a project, then set it up
sentry wizard

# Set up Next.js, picking the project
sentry wizard nextjs

# Set up Next.js for a known org and project
sentry wizard my-org/my-project nextjs

# Set up Next.js for Spotlight, without a Sentry account
SENTRY_SPOTLIGHT=1 sentry wizard nextjs
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
