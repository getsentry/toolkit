import { AsyncLocalStorage } from "node:async_hooks";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  type Envelope,
  type ErrorEvent,
  type FeedbackEvent,
  getCurrentScope,
  getDefaultCurrentScope,
  getDefaultIsolationScope,
  type Scope,
  setAsyncContextStrategy,
  setCurrentClient,
  type StreamedSpanJSON,
} from "@sentry/core";
import { ServerRuntimeClient } from "@sentry/core/server";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { buildServer } from "../server";
import { getServerContext } from "../test-setup";
import type { ToolRegistry } from "../tools/catalog-runtime/availability";
import { FEEDBACK_TOOL_NAME, sentryMcpFeedbackIntegration } from "./feedback";

// buildServer sets the session context once per tools/call request, so tools
// outside the catalog, such as the SDK's feedback tool, get it too. Sentry's
// MCP instrumentation leaves the span status unset for -32602 errors, so calls
// to unregistered tools used to be recorded as `ok` spans.

const beforeSendSpan = vi.fn((span: StreamedSpanJSON) => span);
const beforeSend = vi.fn((event: ErrorEvent) => event);
const send = vi.fn(async (_envelope: Envelope) => ({ statusCode: 200 }));
let sentry: ServerRuntimeClient;

// The MCP instrumentation activates the request span through the async
// context strategy, as @sentry/node and @sentry/cloudflare do in production.
function setAsyncLocalStorageStrategy(): void {
  const storage = new AsyncLocalStorage<{
    scope: Scope;
    isolationScope: Scope;
  }>();
  const getScopes = () =>
    storage.getStore() ?? {
      scope: getDefaultCurrentScope(),
      isolationScope: getDefaultIsolationScope(),
    };
  setAsyncContextStrategy({
    withScope: (callback) => {
      const scope = getScopes().scope.clone();
      return storage.run({ ...getScopes(), scope }, () => callback(scope));
    },
    withSetScope: (scope, callback) =>
      storage.run({ ...getScopes(), scope }, () => callback(scope)),
    withIsolationScope: (callback) => {
      const isolationScope = getScopes().isolationScope.clone();
      return storage.run(
        { scope: getScopes().scope.clone(), isolationScope },
        () => callback(isolationScope),
      );
    },
    withSetIsolationScope: (isolationScope, callback) =>
      storage.run({ scope: getScopes().scope.clone(), isolationScope }, () =>
        callback(isolationScope),
      ),
    getCurrentScope: () => getScopes().scope,
    getIsolationScope: () => getScopes().isolationScope,
  });
}

beforeAll(() => {
  setAsyncLocalStorageStrategy();
  sentry = new ServerRuntimeClient({
    dsn: "https://public@example.com/1",
    integrations: [sentryMcpFeedbackIntegration()],
    stackParser: () => [],
    tracesSampleRate: 1,
    transport: () => ({
      send,
      flush: async () => true,
    }),
    beforeSendSpan,
    beforeSend,
  });
  setCurrentClient(sentry);
  sentry.init();
});

afterEach(() => {
  vi.clearAllMocks();
});

afterAll(async () => {
  await sentry.close();
  getCurrentScope().setClient(undefined);
  setAsyncContextStrategy(undefined);
});

const SESSION_TAGS = {
  "client.id": "telemetry-client",
  "app.client.family": "cursor",
  "app.transport": "http",
};

const SESSION_SPAN_ATTRIBUTES = {
  ...SESSION_TAGS,
  "app.consent.skill.inspect.granted": true,
  "user.id": "user-1",
};

async function callToolSpan(
  name: string,
  args: Record<string, unknown> = { organizationSlug: "sentry-mcp-evals" },
  tools?: ToolRegistry,
): Promise<StreamedSpanJSON> {
  const server = buildServer({
    context: getServerContext({
      clientId: "telemetry-client",
      clientFamily: "cursor",
      transport: "http",
      userId: "user-1",
      grantedSkills: new Set(["inspect"]),
    }),
    ...(tools ? { tools } : {}),
  });
  const client = new Client({ name: "telemetry-test", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    await client.callTool({ name, arguments: args }).catch(() => undefined);
  } finally {
    await client.close();
    await server.close();
  }
  await sentry.flush();
  const span = beforeSendSpan.mock.calls
    .map(([sent]) => sent)
    .find((sent) => sent.name === `tools/call ${name}`);
  if (!span) {
    throw new Error(`No tools/call span for ${name}`);
  }
  return span;
}

it("marks calls to unregistered tools as failed without an error event", async () => {
  const span = await callToolSpan("not_a_sentry_tool");

  expect(span.status).toBe("error");
  expect(span.attributes).toMatchObject({
    "error.type": "unknown_tool",
    "app.transport": "http",
    "client.id": "telemetry-client",
    "rpc.response.status_code": "-32602",
  });
  expect(beforeSend).not.toHaveBeenCalled();
});

it("leaves registered tool spans alone", async () => {
  const span = await callToolSpan("find_projects");

  expect(span.status).toBe("ok");
  expect(span.attributes["error.type"]).toBeUndefined();
  expect(span.attributes).toMatchObject(SESSION_SPAN_ATTRIBUTES);
});

it("keeps the session context on errors from catalog tools", async () => {
  await callToolSpan(
    "failing_tool",
    {},
    {
      failing_tool: {
        name: "failing_tool",
        title: "Failing tool",
        description: "Always fails.",
        inputSchema: {},
        skills: ["inspect"],
        requiredScopes: [],
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: false,
        },
        handler: async () => {
          throw new Error("failing_tool broke");
        },
      },
    },
  );

  expect(beforeSend).toHaveBeenCalledWith(
    expect.objectContaining({
      tags: expect.objectContaining(SESSION_TAGS),
      user: expect.objectContaining({ id: "user-1" }),
    }),
    expect.anything(),
  );
});

it("gives feedback calls the session context", async () => {
  const span = await callToolSpan(FEEDBACK_TOOL_NAME, {
    task: "find the latest errors",
    kind: "idea",
    impact: "friction",
    description: "A search_errors filter for releases would help.",
  });

  expect(span.status).toBe("ok");
  expect(span.attributes["error.type"]).toBeUndefined();
  expect(span.attributes).toMatchObject(SESSION_SPAN_ATTRIBUTES);

  const items = send.mock.calls.flatMap(
    ([[, envelopeItems]]) =>
      envelopeItems as unknown as [{ type: string }, FeedbackEvent][],
  );
  const feedback = items.find(([header]) => header.type === "feedback")?.[1];
  expect(feedback?.tags).toMatchObject(SESSION_TAGS);
  expect(feedback?.user).toMatchObject({ id: "user-1" });
  expect(feedback?.contexts).toMatchObject({
    feedback: { name: "MCP agent (telemetry-test) for user user-1" },
  });
});
