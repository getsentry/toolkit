# Search Issues Agent

Suggests fixes for issue searches that Sentry rejected or that matched nothing.

## Overview

The `search_issues` tool runs the caller's query exactly as written. When Sentry rejects it or nothing matches, it asks this embedded agent for a corrected query and shows it to the caller as a suggestion. The suggestion never runs.

## Architecture

- **Handler**: `../../catalog/search-issues.ts` - MCP tool definition and orchestration
- **Agent**: `agent.ts` - the agent and `suggestSearchIssuesFix`
- **Config**: `config.ts` - System prompt
- **Results**: `results.ts` - Structured result payload and output schema

## Agent Tools

1. **issueFields**: Discovers available fields for issue searches using `dataset="search_issues"`
2. **whoami**: Gets current user information to resolve 'me' references

## Usage

```typescript
search_issues({
  organizationSlug: "my-org",
  query: "is:unresolved lastSeen:-7d userCount:>100",
  limit: 25,
});
```
