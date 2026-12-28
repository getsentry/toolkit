---
name: sentry-cli-mcp
version: 4.10.0-dev.0
description: Start a local Sentry MCP server
requires:
  bins: ["sentry"]
  auth: true
---

# Mcp Commands

Start a local Sentry MCP server

### `sentry mcp [<org/project>]`

Start a local Sentry MCP server

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/ (an organization) or &lt;org&gt;/&lt;project&gt; to limit calls to |

**Flags:**
- `--org <value> - Limit every call to this organization`
- `--project <value> - Limit calls to this project`
- `--access <value> - Access to grant, comma-separated (default: all active access; seer is left out on self-hosted)`
- `--all-access - Grant all active access, including seer on self-hosted`
- `--disable-access <value> - Access to remove, comma-separated`
- `--experimental - Enable forward-looking tool variants and experimental features`
- `--agent-provider <value> - LLM provider for AI-powered search: openai, azure-openai, anthropic, or openrouter`
- `--openai-base-url <value> - OpenAI API base URL`
- `--openai-model <value> - OpenAI model (default: gpt-6-luna)`
- `--anthropic-base-url <value> - Anthropic API base URL`
- `--anthropic-model <value> - Anthropic model (default: claude-sonnet-5-5)`
- `--mcp-url <value> - MCP server URL reported in telemetry`

**Examples:**

```bash
# Start the server with the current CLI login
sentry mcp

# Limit every call to one organization
sentry mcp acme/

# Limit calls to one project
sentry mcp acme/web

# Grant all access, including seer on self-hosted
sentry mcp --all-access

# Grant only inspect and triage access
sentry mcp --access inspect,triage

# Pick the LLM provider for AI-powered search
sentry mcp --agent-provider anthropic
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
