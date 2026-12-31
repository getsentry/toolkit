import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  type ErrorEvent,
  getCurrentScope,
  setAsyncContextStrategy,
  setCurrentClient,
  type StreamedSpanJSON,
} from "@sentry/core";
import { ServerRuntimeClient } from "@sentry/core/server";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { buildServer } from "../server";
import { getServerContext } from "../test-setup";
import { setAsyncLocalStorageStrategy } from "../test-utils/async-context";

// Sentry's MCP instrumentation leaves the span status unset for -32602
// errors, so calls to unregistered tools used to be recorded as `ok` spans.

const beforeSendSpan = vi.fn((span: StreamedSpanJSON) => span);
const beforeSend = vi.fn((event: ErrorEvent) => event);
let sentry: ServerRuntimeClient;

beforeAll(() => {
  setAsyncLocalStorageStrategy();
  sentry = new ServerRuntimeClient({
    dsn: "https://public@example.com/1",
    integrations: [],
    stackParser: () => [],
    tracesSampleRate: 1,
    transport: () => ({
      send: async () => ({ statusCode: 200 }),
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

async function callToolSpan(name: string): Promise<StreamedSpanJSON> {
  const server = buildServer({
    context: getServerContext({
      transport: "http",
      grantedAccess: new Set(["inspect"]),
    }),
  });
  const client = new Client({ name: "telemetry-test", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    await client
      .callTool({ name, arguments: { organizationSlug: "sentry-mcp-evals" } })
      .catch(() => undefined);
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
    "rpc.response.status_code": "-32602",
  });
  expect(beforeSend).not.toHaveBeenCalled();
});

it("leaves registered tool spans alone", async () => {
  const span = await callToolSpan("find_projects");

  expect(span.status).toBe("ok");
  expect(span.attributes["error.type"]).toBeUndefined();
  expect(span.attributes).toMatchObject({ "app.transport": "http" });
});

it("traces a renamed tool under the name the client called", async () => {
  // This call leaves out transactionName, so the renamed tool refuses it.
  const span = await callToolSpan("get_profile");

  expect(span.status).toBe("error");
  expect(span.attributes).toMatchObject({ "mcp.tool.name": "get_profile" });
  expect(span.attributes["error.type"]).not.toBe("unknown_tool");
});
