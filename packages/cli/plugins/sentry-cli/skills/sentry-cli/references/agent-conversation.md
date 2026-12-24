---
name: sentry-cli-agent-conversation
version: 4.10.0-dev.0
description: List and view agent conversations
requires:
  bins: ["sentry"]
  auth: true
---

# Agent-conversation Commands

List and view agent conversations

### `sentry agent-conversation list [<org/project>]`

List recent agent conversations

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/ (all projects), &lt;org&gt;/&lt;project&gt;, or &lt;project&gt; (search) |

**Flags:**
- `-n, --limit <value> - Number of conversations (1-1000) - (default: "25")`
- `-q, --query <value> - Any matching span selects its conversation; totals include all spans in selected projects, environments, and time range`
- `-e, --environment <value>... - Filter by environment (repeatable, comma-separated)`
- `-s, --sort <value> - One conversation field; prefix - for descending (default: -conversation.age; ID breaks ties)`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01" - (default: "7d")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `conversationId` | string |  |
| `webUrl` | string |  |
| `title` | string \| null |  |
| `flow` | array |  |
| `errors` | number |  |
| `llmCalls` | number |  |
| `toolCalls` | number |  |
| `totalTokens` | number |  |
| `totalCost` | number |  |
| `startTimestamp` | number |  |
| `endTimestamp` | number |  |
| `traceCount` | number |  |
| `traceIds` | array |  |
| `firstInput` | string \| null |  |
| `lastOutput` | string \| null |  |
| `user` | object \| null |  |
| `toolNames` | array |  |
| `toolErrors` | number |  |

**Examples:**

```bash
# List recent agent conversations
sentry agent-conversation list

# Explicit organization (all projects)
sentry agent-conversation list my-org/

# One project
sentry agent-conversation list my-org/my-project

# Find a project across organizations
sentry agent-conversation list my-project

# Show more, last 24 hours
sentry agent-conversation list --limit 50 --period 24h

# Sort by highest error count
sentry agent-conversation list --sort -conversation.errors

# Sort by lowest total cost
sentry agent-conversation list --sort conversation.totalCost

# Find conversations with errors
sentry agent-conversation list -q "conversation.errors:>0"

# Find conversations for an agent
sentry agent-conversation list -q "gen_ai.agent.name:my-agent"

# Find conversations with more than two tool calls
sentry agent-conversation list -q "conversation.toolCalls:>2"

# Find conversations that used a tool
sentry agent-conversation list -q "gen_ai.tool.name:search_issues"

# Only show conversations from production
sentry agent-conversation list my-org/my-project -e production

# Paginate through project results
sentry agent-conversation list my-org/my-project -c next
```

### `sentry agent-conversation view [<org>/]<conversation-id>`

View an agent conversation transcript

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/]<conversation-id>` | Organization slug (optional) and conversation ID |

**Flags:**
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `conversationId` | string | Conversation ID |
| `org` | string | Organization slug |
| `title` | string \| null | Conversation title, or null before one is set |
| `turns` | array | Each turn: its span and trace, start and end (Unix seconds), user and assistant content, tool calls, model, agent and tokens |
| `turns[].turn` | number |  |
| `turns[].spanId` | string |  |
| `turns[].traceId` | string |  |
| `turns[].started` | number |  |
| `turns[].ended` | number |  |
| `turns[].durationMs` | number |  |
| `turns[].userContent` | string \| null |  |
| `turns[].assistantContent` | string \| null |  |
| `turns[].toolCalls` | array |  |
| `turns[].toolCalls[].name` | string |  |
| `turns[].toolCalls[].spanId` | string |  |
| `turns[].toolCalls[].timestamp` | number |  |
| `turns[].toolCalls[].durationMs` | number |  |
| `turns[].toolCalls[].status` | string \| null |  |
| `turns[].model` | string \| null |  |
| `turns[].agentName` | string \| null |  |
| `turns[].totalTokens` | number |  |
| `turns[].status` | string \| null |  |
| `errors` | number | Errors in the conversation |
| `llmCalls` | number | LLM calls |
| `toolCalls` | number | Tool calls |
| `toolErrors` | number | Tool calls that failed |
| `totalCost` | number | Total cost in USD |
| `totalTokens` | number | Total tokens |
| `traceIds` | array | Traces the conversation spans |
| `spanCount` | number | Spans fetched |
| `projects` | array | Slugs of the projects in it |
| `startTimestamp` | number | Start, in Unix seconds |
| `endTimestamp` | number | End, in Unix seconds |
| `truncated` | boolean | Whether the span fetch hit its limit |

**Examples:**

```bash
# View full transcript (organization auto-detected)
sentry agent-conversation view conv-123

# Explicit organization
sentry agent-conversation view my-org/conv-123

# JSON output
sentry agent-conversation view my-org/conv-123 --json
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
