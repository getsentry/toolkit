# Sentry MCP Documentation

MCP spans `packages/mcp-core/`, `packages/mcp-server/` (built from `packages/cli/`), and
`packages/mcp-cloudflare/`, with mocks, evals, and a test client in neighboring
packages. Its guides stay in root `docs/` because no single MCP package owns
them. The [Toolkit index](../README.md) also links the CLI and shared guides.

## Supported Clients

- [Supported harnesses](harnesses.md) — tier 1 and tier 2 agent harnesses we
  design for, and their native MCP tool search support.

## Events

- [MCP Events](events.md) — the experimental `feedback.created` and
  `issue.created` event types, and how the stdio server delivers them.

## Save and reopen Explore queries

Use `create_explore_saved_query` to save a query and
`get_explore_saved_query` to load it by ID. The definition keeps charts and
transformations in order. To give two charts different transformations on the
same aggregate, add a separate `aggregateField` entry for each chart.

Use `projectFilter` with scope `selected` and a list of `projectSlugs` to target
specific projects. Use scope `all` for All Projects or `my` for My Projects.

Send only the fields you want to change to `update_explore_saved_query`.
Supplying `query` replaces the full list. To edit a chart, retrieve the saved
list, change that chart, and send the list back. Set `transformations` to `[]`
on the chart to clear its pipeline. Sentry requires the chart transformation
feature to accept a `transformations` field, including an empty list.

The returned `savedQueriesUrl` opens Sentry's Saved Queries page filtered by
name. Select the query there to use Sentry's native Explore restore flow. For
an ungrouped time series supported by `search_traces`, `search_logs`, or
`search_metrics`, you can also reuse the saved filters, project, interval, and
ordered axes in the search tool. Repeat the aggregate for each saved axis.

Retrieval requires the Inspect skill and a token with `saved_query:read`.
Creation requires the Project Management skill and `saved_query:write`.
Updating requires both scopes. The tools use `project:read` to resolve
selected projects. In a project-scoped session, saved queries must target
exactly that project.

## Develop and Test

- [Architecture](../architecture/overview.md) — MCP packages and transports.
- [Adding tools](../contributing/adding-tools.md) and
  [tool responses](../contributing/tool-responses.md) — tool implementation and
  output policy.
- [API patterns](../contributing/api-patterns.md),
  [search events](../contributing/search-events-api-patterns.md),
  [common patterns](../contributing/common-patterns.md), and
  [error handling](../contributing/error-handling.md) — MCP client conventions.
- [Testing](../testing/overview.md), [stdio](../testing/stdio.md), and
  [remote](../testing/remote.md) — tests and transport QA.

## Run and Release

- [Security](../operations/security.md),
  [stdio authentication](../operations/stdio-auth.md), and
  [OAuth sign-out](../operations/oauth-signout-playbook.md).
- [Embedded agents](../operations/embedded-agents.md),
  [monitoring](../operations/monitoring.md), and
  [logging](../operations/logging.md).
- [Cloudflare overview](../cloudflare/overview.md),
  [architecture](../cloudflare/architecture.md), and
  [OAuth](../cloudflare/oauth-architecture.md).
- [Stdio release](../releases/stdio.md) and
  [Cloudflare deployment](../releases/cloudflare.md).
- [Integrations](../integrations/claude-code-plugin.md).
