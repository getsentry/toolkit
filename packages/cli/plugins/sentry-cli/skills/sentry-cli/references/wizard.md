---
name: sentry-cli-wizard
version: 4.9.0-dev.0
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
- `--app-target <value> - Xcode app target that SnapshotPreviews uses, instead of picking one (apple-snapshots only)`
- `--hosted-test-target <value> - Hosted XCTest target that renders the snapshots, instead of picking one (apple-snapshots only)`
- `--tracing - Answer yes to "Do you want to enable Tracing to track the performance of your application?" instead of asking; --no-tracing answers no`
- `--replay - Answer yes to "Do you want to enable Session Replay to get a video-like reproduction of errors during a user session?" instead of asking; --no-replay answers no`
- `--logs - Answer yes to "Do you want to enable Logs to send your application logs to Sentry?" instead of asking; --no-logs answers no`
- `--profiling - Answer yes to "Do you want to enable Profiling to track application performance in detail?" instead of asking; --no-profiling answers no`
- `--feedback - Answer yes to "Do you want to enable the User Feedback Widget to collect feedback from your users?" instead of asking; --no-feedback answers no (react-native only)`
- `--instrumentation-api - Answer yes to "Do you want to use the Instrumentation API for automatic tracing of loaders, actions, and middleware?" instead of asking; --no-instrumentation-api answers no (react-router only)`
- `--example-page - Answer yes to "Do you want to create an example page to test your Sentry setup?" instead of asking; --no-example-page answers no`
- `--example-component - Answer yes to "Do you want to create an example component to test your Sentry setup?" instead of asking; --no-example-component answers no (angular, nuxt only)`
- `--pod-install - Answer yes to "Do you want to run pod install now?" instead of asking; --no-pod-install answers no (react-native only)`
- `--update-packages - Answer yes to "Do you want to update Sentry packages that are already installed to the latest version?" instead of asking; --no-update-packages answers no`
- `--run-formatters - Answer yes to "Do you want to run your project's formatters (Prettier, Biome) on the changed files?" instead of asking; --no-run-formatters answers no`
- `--mcp - Answer yes to "Do you want to add a project-scoped MCP server configuration for the Sentry MCP?" instead of asking; --no-mcp answers no`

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
