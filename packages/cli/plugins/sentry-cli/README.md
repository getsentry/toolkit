# Sentry CLI

This plugin teaches Claude to use the [Sentry CLI](https://cli.sentry.dev). Ask about an issue, trace, log, or release, and Claude runs the right `sentry` command and reads the result.

For example:

- "What are the newest unresolved issues in this project?"
- "Find the root cause of PROJ-123."
- "Show me the slowest traces from the last hour."
- "Add Sentry to this app."

## Requirements

The plugin doesn't include the CLI. Install it and log in:

```bash
curl https://cli.sentry.dev/install -fsS | bash
sentry auth login
```

For Windows, Homebrew, and npm, see the [installation guide](https://cli.sentry.dev/getting-started/).

## What it runs and sends

The plugin contains only instructions. It has no hooks, scripts, or MCP servers.

When Claude follows those instructions, it runs `sentry` commands on your machine:

- Commands use your Sentry login to read data from your Sentry organization. Some can also change it, such as resolving an issue or creating a release.
- The CLI sends usage data and error reports about itself to Sentry. You can [turn telemetry off](https://cli.sentry.dev/configuration/#telemetry).
- Claude may run `sentry cli feedback` to tell the CLI maintainers about a command that didn't work. The instructions tell it to leave out secrets and personal data. Turning telemetry off also turns feedback off.

## Links

- [Commands](https://cli.sentry.dev/commands/)
- [Source code](https://github.com/getsentry/toolkit/tree/main/packages/cli)
- [Report a problem](https://github.com/getsentry/toolkit/issues)
