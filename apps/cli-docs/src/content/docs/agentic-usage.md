---
title: Agentic Usage
description: Enable AI coding agents to use the Sentry CLI
---

AI coding agents can use the Sentry CLI through the skill system, which lets them interact with Sentry directly from your development environment. Any agent that reads skills from `~/.agents` can use the skill.

<!-- GENERATED:START detected-agents -->
The CLI detects Claude Code, Claude Cowork, Grok Build, Windsurf, GitHub Copilot, Gemini CLI, OpenAI Codex, Antigravity, Goose, Amp, Augment, OpenCode, Cline, Grok Build TUI, Kimi, Junie, and OpenClaw.
<!-- GENERATED:END detected-agents -->

## Automatic Installation

The curl installer runs `sentry cli setup`, which installs agent skills into detected agent root directories (`~/.claude`, `~/.agents`). After a Homebrew or package-manager install, run `sentry cli setup` yourself. `sentry cli upgrade` also refreshes skills. No network fetch is needed — skill files are embedded in the binary.

This uses the same `~/.agents` convention as [dotagents](https://github.com/getsentry/dotagents), Sentry's first-party tool for installing agent skills. See [Manual Installation](#manual-installation) to add the skill with dotagents yourself.

To skip automatic skill installation, pass `--no-agent-skills` to `sentry cli setup` (or to the install script or `sentry cli upgrade`). The CLI remembers this choice, so later upgrades also skip skills. Run `sentry cli defaults agent-skills on` to turn installation back on.

## Manual Installation

### dotagents (recommended)

[dotagents](https://github.com/getsentry/dotagents) is Sentry's first-party tool for installing agent skills. It configures Claude, Cursor, Codex, Grok, VS Code, OpenCode, and more from a single `agents.toml`.

Add the Sentry CLI skill from its well-known source:

```bash
npx @sentry/dotagents add https://cli.sentry.dev sentry-cli
```

This installs the skill globally under `~/.agents/` and makes it available across all your projects. The first `add` bootstraps `~/.agents/agents.toml` for you — no `init` step is required.

To install the skill for a single repository instead, initialize project scope first, then add it:

```bash
npx @sentry/dotagents --project init
npx @sentry/dotagents --project add https://cli.sentry.dev sentry-cli
```

### skills

Alternatively, use the `skills` CLI:

```bash
npx skills add https://cli.sentry.dev
```

Either command registers the Sentry CLI as a skill that your agent can invoke when needed.

## Capabilities

With this skill, agents can:

- **View issues** - List and inspect Sentry issues from your projects
- **Inspect events** - Look at specific error events and their details
- **AI analysis** - Get root cause analysis and fix plans via Seer AI
- **Browse projects** - List projects and organizations you have access to
- **Explore the API** - Browse API endpoints with `sentry schema` and make arbitrary requests with `sentry api`
- **Query documentation** - Ask questions about Sentry setup and configuration with `sentry docs`
- **Make API calls** - Execute arbitrary Sentry API requests
- **Authenticate** - Help you set up CLI authentication
- **View agent conversations** - List and inspect AI agent conversation transcripts with `sentry agent-conversation`
- **Check service status** - Query the Sentry status page with `sentry status` (no auth required)
- **Process WebAssembly** - Add build IDs and split debug data from wasm modules with `sentry debug-files wasm split` (no auth required)

## How It Works

When you ask your agent about Sentry errors or want to investigate an issue, the agent uses CLI commands to fetch real data from your Sentry account. For example:

- "Show me the latest issues in my project" → `sentry issue list`
- "What's the stack trace for ISSUE-123?" → `sentry issue view ISSUE-123`
- "List all projects in my organization" → `sentry project list my-org/`
- "What API endpoints exist for releases?" → `sentry schema releases`
- "How do I set up source maps for Next.js?" → `sentry docs "source maps Next.js"`
- "What is Sentry's status right now?" → `sentry status`
- "Show me recent agent conversations" → `sentry agent-conversation list`

The CLI has dedicated commands for most Sentry tasks, so agents should prefer `sentry` commands over constructing raw API calls. The `sentry docs` command queries Sentry's documentation directly from the terminal, the `sentry schema` command provides built-in API exploration, and `sentry api` handles authenticated requests for anything not covered by a dedicated command.

The skill uses your existing CLI authentication, so you'll need to run `sentry auth login` first if you haven't already.

When the CLI detects an agent, its error messages also ask the agent to tell the Sentry CLI team, with `sentry cli feedback`, when a task took several tries or was hard to figure out. People don't see this line, and it's left out while telemetry is off.

## MCP Server

Agents that speak the Model Context Protocol can use Sentry through the CLI's
MCP server instead of, or alongside, the skill. Register
[`sentry mcp`](../commands/mcp/) as a stdio MCP server. It uses your CLI login,
so the MCP config needs no token:

```bash
claude mcp add sentry -- sentry mcp
```

Other clients take `{"command": "sentry", "args": ["mcp"]}`. Pass `<org>/` or
`<org>/<project>` after `mcp` to limit the server to one organization or
project. See [mcp.sentry.dev](https://mcp.sentry.dev/?transport=cli) for setup
steps for each client.

## Requirements

- An authenticated Sentry CLI installation (`sentry auth login`)
- An AI coding agent that supports the skills system, such as one of the agents listed at the top of this page or any agent that reads from `~/.agents`
