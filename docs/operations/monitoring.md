# Monitoring

Observability patterns using Sentry across the MCP server.

## Architecture

Different Sentry SDKs for different environments:

- **Core server**: `@sentry/core` (platform-agnostic)
- **Cloudflare Workers**: `@sentry/cloudflare`
- **Node.js stdio**: `@sentry/node`. The stdio server always reports to the
  Sentry CLI's project (`SENTRY_CLI_DSN`) and honors the CLI's opt-outs
  (`SENTRY_CLI_NO_TELEMETRY=1`, `DO_NOT_TRACK=1`, or
  `sentry cli defaults telemetry off`). It never reads `SENTRY_DSN`: a server
  started from a project shell or IDE would inherit the app's DSN.
- **React client**: `@sentry/react`

## Core Server Instrumentation

### Error Logging

See `logIssue` in `packages/mcp-core/src/telem/logging.ts` (documented in [Logging Reference](logging.md)) for the canonical way to create an Issue and structured log entry.

For event schema failures, see [Event Validation Diagnostics](../../TELEMETRY.md#event-validation-diagnostics)
for the `contextType` diagnostic and its privacy constraints.

### Tracing Pattern

```typescript
export async function createTracedToolHandler<T extends ToolName>(
  name: T,
  handler: ToolHandlerFunction<T>,
): Promise<[T, ToolHandlerFunction<T>]> {
  return [
    name,
    async (context: ServerContext, params: ToolParams<T>) => {
      const attributes = {
        "gen_ai.tool.name": name,
        ...extractMcpParameters(params),
      };

      return await withActiveSpan(`tools/call ${name}`, attributes, async () =>
        handler(context, params),
      );
    },
  ];
}
```

### Request Context

Call `setTargetTagsAndAttributes()` from `src/telem/scope.ts` after
resolving the organization, including from URLs. It sets the Sentry
resources that the tool call targets as scope attributes for streamed spans,
logs, and metrics, and as tags for errors. It requires `organizationSlug`.
All other `Target` fields are optional, such as `projectSlug`, `teamSlug`,
`issueId`, or `traceId`, so a tool can pass its `params` directly when they
use these names. A numeric `projectSlugOrId` becomes `project.id`, any other
value `project.slug`. To send a new kind of resource, add a field to
`Target` and its key to `targetKeys`.

For other searchable values that are not a target, such as `client.id` or
`doc.path`, put the keys in one object and pass it to both `setTags` and
`setAttributes` from `@sentry/core`. SDK v11 no longer copies scope tags
onto spans, so do not call `setTag` alone.

For values set at startup, put the same keys in both `initialScope.tags` and
`initialScope.attributes` of `Sentry.init`.

### Span Management

```typescript
async function withActiveSpan<T>(
  name: string,
  attributes: Record<string, any>,
  fn: () => Promise<T>,
): Promise<T> {
  const activeSpan = getActiveSpan();
  const span = activeSpan?.startSpan(name) ?? startInactiveSpan({ name });

  span.setAttributes(attributes);

  try {
    return await fn();
  } catch (error) {
    span.setStatus({ code: 2, message: error.message });
    throw error;
  } finally {
    span.end();
  }
}
```

## Cloudflare Workers Setup

### Configuration

```typescript
// sentry.config.ts
export default function getSentryConfig(env: Env, context: ExecutionContext) {
  return {
    dsn: env.VITE_SENTRY_DSN,
    environment: env.VITE_SENTRY_ENVIRONMENT || "development",
    context,
    integrations: [Sentry.rewriteFramesIntegration({ root: "/" })],
    beforeSend(event) {
      // Redact sensitive data
      if (event.request?.headers?.authorization) {
        event.request.headers.authorization = "[REDACTED]";
      }
      return event;
    },
  };
}
```

### Worker Instrumentation

```typescript
export default Sentry.withSentry((env) => getSentryConfig(env), {
  async fetch(request, env, ctx): Promise<Response> {
    // Attach OAuth provider to request
    request.OAUTH_PROVIDER = oAuthProvider.configure(/* ... */);
    return app.fetch(request, env, ctx);
  },
});
```

## Node.js Stdio Setup

```typescript
// Init at startup
import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: SENTRY_CLI_DSN,
  enabled: isTelemetryEnabled(),
  environment: process.env.NODE_ENV || "production",
  integrations: [Sentry.nodeProfilingIntegration()],
  tracesSampleRate: 0.1,
  profilesSampleRate: 0.1,
});

// Handle uncaught errors
process.on("uncaughtException", (error) => {
  Sentry.captureException(error);
  process.exit(1);
});
```

## OpenTelemetry Semantic Conventions

Sentry follows OpenTelemetry semantic conventions for consistent observability.

### MCP Attributes (Model Context Protocol)

Based on the current [OpenTelemetry MCP conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/mcp/), the standard MCP semantic attributes are:

- `mcp.method.name` - The name of the request or notification method (e.g., "notifications/cancelled", "initialize", "tools/call")
- `mcp.protocol.version` - The MCP protocol version (e.g., "2025-06-18")
- `mcp.resource.uri` - The value of the resource URI (e.g., "postgres://database/customers/schema", "file:///home/user/documents/report.pdf")
- `mcp.session.id` - Identifies MCP session (e.g., "191c4850af6c49e08843a3f6c80e5046")

Current MCP spans also use related OpenTelemetry attributes outside the `mcp.*` namespace:

- `gen_ai.prompt.name` - The prompt or prompt template name
- `gen_ai.tool.name` - The tool name
- `jsonrpc.request.id` - The JSON-RPC request ID
- `rpc.response.status_code` - The JSON-RPC response status or error code
- `error.type` - Why a failed tool span failed: `tool_error` for an `isError` tool result (set by the Sentry SDK), or `unknown_tool` for a call to a tool name the server does not register
- `network.transport` - Transport protocol (`pipe` for stdio, `tcp` or `quic` for HTTP)
- `gen_ai.tool.call.arguments.<key>` - Per-key effective tool arguments after constraints
- `gen_ai.tool.call.result` - Tool result payload when explicitly recorded for low-risk structured outputs
- `gen_ai.tool.call.result.count` - Sentry MCP extension for result counts, including zero-result tool calls
- `gen_ai.tool.call.result.size` - UTF-8 byte length of the result's text content, which clients pass to the model

### Application-Owned Attributes

These are Sentry MCP application attributes that are not part of the MCP semantic convention:

- `app.resource.type` - Resolved Sentry resource type for `get_sentry_resource`
- `app.transport` - The product transport label (values: "http", "sse", "stdio")
- `app.client.family` - Low-cardinality MCP client bucket derived from User-Agent or registered client name
- `app.access.method` - How an `/mcp` request authenticates, read from its Authorization scheme: `mcp_grant` (OAuth bearer), `sentry_access` (`Sentry-Bearer`), `none`, or `other`
- `app.access.upstream.kind` - Kind of the Sentry token behind an authenticated `/mcp` request, from its prefix: `user`, `org`, `user_app`, `integration`, `service_account`, or `unprefixed`
- `app.constraint.organization_slug` - Session organization constraint
- `app.constraint.project_slug` - Session project constraint
- `app.server.mode.experimental` - Whether experimental tools are enabled for this MCP request or stdio session
- `app.server.distribution` - The program serving the session (values: `cli` for `sentry mcp`, `stdio` for `@sentry/mcp-server`, `cloud` for mcp.sentry.dev)
- `app.consent.access.<access>.granted` - Per-access boolean attributes for access granted to the MCP request. Access ids are normalized with `-` replaced by `_`
- `app.side_quest.<id>` - The state of each side quest a tool call detected; unset when not detected. Ids are stable snake_case. Values:
  - `shown`
  - `capped`: detected but cut by the limit of 3
  - `held_out`: the organization is in an experiment's control group
  - `suppressed`: a quest with `repeat` that this user saw within its period
  - `no_history`: a quest with `repeat` where the server keeps no history, such as stdio or token auth
  - `history_error`: a quest with `repeat` whose history read failed or timed out
- `app.side_quests.detected`, `app.side_quests.shown` - Integer counts of side quests detected and shown; `0` when detectors ran and found none. Each quest also increments a counter metric named for its state (`app.side_quest.shown`, `held_out`, `suppressed`, `no_history` or `history_error`), tagged `side_quest.id`; trace sampling does not drop them
- `app.side_quest.<id>.project_ids` - Comma-separated numeric IDs of the projects a shown or hidden quest is about, for every quest except `related_issues_open`, which records issue IDs instead
  - Quests with a held-out half: the counter metrics carry the same list as `side_quest.project_ids`, so analytics can compare setup for the exact projects in each half
  - `js_source_maps`, `missing_stack_trace`, `missing_user_identity`, `logs_not_stored` and `spans_not_stored` have no held-out half, so their IDs are on the span only, to add no counter series per project. They support a before-and-after comparison for each project, not a causal one: setup changes for other reasons, and a `*_not_stored` quest can clear when a quota resets
  - mcp.sentry.dev samples traces at 0.3, so for those five quests most showings there leave no project ID. Use the counters for totals
  - Issue quests also run against self-hosted Sentry, whose project IDs can match unrelated ones on sentry.io. Filter on `app.upstream.host` before joining on the ID
- `app.side_quest.related_issues_open.issue_ids` - Comma-separated short IDs of the related issues that `update_issue`'s `related_issues_open` quest lists (up to 3), so analytics can match a later `get_sentry_resource` or `update_issue` call to a suggested issue
- `app.side_quest.related_issues_open.count` - Integer count of related issues still open when `update_issue` shows the `related_issues_open` quest, the number its tip states; a lower bound when a relation type filled its page
- `app.search_attributes.outcome` - How a `search_attributes` call ended: `list` (no `query`), `best_match`, `candidates`, `no_match`, `none_seen` (no attributes in the period), or a fallback to listing, `no_ai_provider` or `ai_unavailable`
- `app.search_attributes.key_cap_reached` - Whether any attribute type came back near the attributes endpoint's limit of about 1000 keys, so the first list may be missing keys
- `app.upstream.host` - Upstream Sentry host configured for the server
- `app.url.full` - MCP URL configured for stdio

### User Agent Tracking

Following [OpenTelemetry semantic conventions for user agent](https://opentelemetry.io/docs/specs/semconv/attributes-registry/user-agent/):

- `user_agent.original` - The original User-Agent header value from the client

**Cloudflare Transport**: Captured from the initial SSE/WebSocket connection request headers and cached for the session

### Network Attributes

Based on [OpenTelemetry network conventions](https://github.com/open-telemetry/semantic-conventions/blob/main/docs/registry/attributes/network.md):

- `network.transport` - Transport protocol used ("pipe" for stdio, "tcp" for SSE)

### GenAI Attributes (Generative AI)

Based on [OpenTelemetry GenAI conventions](https://github.com/open-telemetry/semantic-conventions/blob/main/docs/registry/attributes/gen-ai.md):

- `gen_ai.provider.name` - The AI provider name (e.g., "anthropic")
- `gen_ai.request.model` - Name of the GenAI model
- `gen_ai.request.max_tokens` - Maximum tokens to generate
- `gen_ai.operation.name` - Type of operation (e.g., "chat")
- `gen_ai.usage.input_tokens` - Number of tokens in input
- `gen_ai.usage.output_tokens` - Number of tokens in response

### Span Naming Pattern

Follows the format: `{mcp.method.name} {target}` per OpenTelemetry MCP semantic conventions

- Tools: `tools/call {tool_name}` (e.g., `tools/call find_issues`)
- Prompts: `prompts/get {prompt_name}` (e.g., `prompts/get analyze-code`)
- Resources: `resources/read` by default. Do not include resource URIs in span names unless explicitly opted in because they can be high-cardinality.
- Connect/auth spans may use local names such as `mcp.connect/stdio` and `mcp.auth/oauth`; these are span names, not semantic attribute namespaces.

**Note**: Span names are flexible and can be adjusted based on your needs. However, attribute names MUST follow the OpenTelemetry semantic conventions exactly as specified above.

### Example Attributes

```typescript
// MCP Tool Execution
{
  "gen_ai.tool.name": "find_issues",
  "mcp.session.id": "191c4850af6c49e08843a3f6c80e5046"
}

// GenAI Agent
{
  "gen_ai.provider.name": "anthropic",
  "gen_ai.request.model": "claude-3-5-sonnet-20241022",
  "gen_ai.operation.name": "chat",
  "gen_ai.usage.input_tokens": 150,
  "gen_ai.usage.output_tokens": 2048
}

// Connection
{
  "network.transport": "pipe",  // "pipe" for stdio, "tcp" for SSE
  "mcp.session.id": "191c4850af6c49e08843a3f6c80e5046",
  "app.transport": "stdio",  // Custom attribute: "stdio" or "sse"
  "service.version": "1.2.3"  // Version of the MCP server/client
}

// MCP Client
{
  "mcp.session.id": "191c4850af6c49e08843a3f6c80e5046",
  "network.transport": "pipe",  // "pipe" for stdio, "tcp" for SSE
  "app.transport": "stdio",  // Custom attribute: "stdio" or "sse"
  "gen_ai.provider.name": "anthropic",
  "gen_ai.request.model": "claude-3-5-sonnet-20241022",
  "gen_ai.operation.name": "chat",
  "service.version": "1.2.3"  // Version of the MCP client
}
```

## Error Classification

### Skip Logging For:

- `UserInputError` - Expected user errors
- 4xx API responses (except 429)
- Validation errors

### Always Log:

- 5xx errors
- Network failures
- Unexpected exceptions
- Rate limit errors (429)

## Performance Monitoring

### Metrics Product For HTTP Responses

For Cloudflare HTTP traffic we send custom Metrics product counters through the
JavaScript SDK metrics API:

- `app.server.response` - Count of tracked HTTP responses

Shared low-cardinality attributes:

- `http.request.method` - HTTP method
- `http.route` - Normalized route template
- `http.response.status_code` - Final HTTP status code
- `app.response.status_class` - Status family such as `2xx` or `4xx`
- `app.route.group` - Coarse route family: `mcp`, `oauth`, `chat`, or `search`

Request-wide attributes. The Cloudflare worker sets these on the isolation
scope with `setRequestTelemetry()` (`src/server/oauth/telemetry.ts`), so every
span, log, and metric of the request carries them, including requests that
are rate-limited or fail authentication:

- `app.client.family` - On every request
- `app.access.method` - On `/mcp` requests
- `app.access.upstream.kind` - On authenticated `/mcp` requests

Additional attributes on MCP response metrics:

- `app.client.family` - Bucketed MCP client User-Agent
- `app.server.mode.experimental` - `true` when the MCP URL includes `?experimental=1`

Additional attributes on direct OAuth client endpoints:

- `app.client.family` - Bucketed client User-Agent on `/oauth/token` and
  `/oauth/register`

Optional local rate-limit attributes:

- `app.response.reason` - `local_rate_limit`
- `app.rate_limit.scope` - `ip` or `user`

Optional OAuth error attributes:

- `app.access.error.code` - Bounded OAuth error code such as `invalid_access`,
  `invalid_grant`, or `other`
- `app.access.error.reason` - Low-cardinality description bucket such as
  `invalid_access` or `grant_not_found`
- `app.access.request.header_shape` - 401 Authorization header shape such as `missing`,
  `wrapper`, or `malformed`
- `app.access.grant.id_hash` - Non-secret grant fingerprint on grant lifecycle
  logs
- `app.access.grant.age_bucket` - Bounded MCP grant age at refresh/revocation
- `app.access.upstream.expires_in_bucket` - Bounded remaining time before the
  original upstream Sentry expiry at refresh/revocation

Interpretation:

- Use `sum(app.server.response)` grouped by `http.route` and
  `http.response.status_code` for response rates
- Use `sum(app.server.response)` filtered to the MCP route and grouped by
  `app.server.mode.experimental` for mode adoption
- Use `sum(app.server.response)` filtered by
  `app.response.reason=local_rate_limit` to measure when we rate-limited the
  customer
- Use `sum(app.server.response)` filtered by `app.access.error.code=invalid_access`
  and grouped by `app.client.family`, `app.access.error.reason`, and
  `app.access.request.header_shape` for OAuth failure attribution
- Upstream/provider 429s increment `app.server.response` with status `429`, but
  do not include `app.response.reason`

### Traces Configuration

```typescript
{
  tracesSampleRate: 0.1,      // 10% in production
  profilesSampleRate: 0.1,    // 10% of traces
}
```

## Environment Variables

### Required for Monitoring

```bash
# Cloudflare (build-time)
VITE_SENTRY_DSN=https://...@sentry.io/...
VITE_SENTRY_ENVIRONMENT=production

# Node.js stdio (runtime): telemetry goes to the CLI's project; opt out with
SENTRY_CLI_NO_TELEMETRY=1
```

## Best Practices

1. **Context is King**: Always include relevant context
2. **Redact Secrets**: Never log tokens or sensitive data
3. **Sample Wisely**: Use appropriate sampling rates
4. **Tag Everything**: Use consistent tags for filtering
5. **Skip Expected Errors**: Don't pollute with user errors

## References

- Core logging: `packages/mcp-core/src/logging.ts`
- Worker config: `packages/mcp-cloudflare/src/server/sentry.config.ts`
- Tracing helpers: `packages/mcp-core/src/tracing.ts`
- Sentry docs: https://docs.sentry.io/
