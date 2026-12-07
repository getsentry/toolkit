import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { getCurrentScope, setCurrentClient } from "@sentry/core";
import { ServerRuntimeClient } from "@sentry/core/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../server";
import { createTestContext } from "../test-utils/context";
import { FEEDBACK_TOOL_NAME, sentryMcpFeedbackIntegration } from "./feedback";

let sentry: ServerRuntimeClient | undefined;

function initSentry(dsn: string | undefined): ServerRuntimeClient {
  sentry = new ServerRuntimeClient({
    dsn,
    integrations: [sentryMcpFeedbackIntegration()],
    stackParser: () => [],
    transport: () => ({
      send: async () => ({ statusCode: 200 }),
      flush: async () => true,
    }),
  });
  setCurrentClient(sentry);
  sentry.init();
  return sentry;
}

async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const server = buildServer({ context: createTestContext() });
  const client = new Client({ name: "feedback-test", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return await run(client);
  } finally {
    await client.close();
    await server.close();
  }
}

afterEach(async () => {
  await sentry?.close();
  sentry = undefined;
  getCurrentScope().setClient(undefined);
});

describe("sentryMcpFeedbackIntegration", () => {
  it("adds the feedback tool and sends scrubbed reports to Sentry", async () => {
    const client = initSentry("https://public@example.com/1");
    const captureEvent = vi.spyOn(client, "captureEvent");

    const result = await withClient(async (mcp) => {
      // The tool is registered after buildServer turns listChanged off.
      expect(mcp.getServerCapabilities()?.tools).toEqual({
        listChanged: false,
      });
      const { tools } = await mcp.listTools();
      expect(
        tools.find((tool) => tool.name === FEEDBACK_TOOL_NAME)?.description,
      ).toContain("not the user's Sentry organization");

      return await mcp.callTool({
        name: FEEDBACK_TOOL_NAME,
        arguments: {
          task: "find the latest errors",
          kind: "broken",
          impact: "worked_around",
          description: "search_errors failed with token sntrys_abc123",
          toolName: "search_errors",
        },
      });
    });
    await client.flush();

    expect(result.isError).not.toBe(true);
    const event = captureEvent.mock.calls.at(-1)?.[0];
    expect(event?.contexts?.["feedback"]?.["message"]).toMatchInlineSnapshot(`
      "Task: find the latest errors
      Tool: search_errors

      search_errors failed with token [REDACTED_SENTRY_TOKEN]"
    `);
    expect(event?.tags).toMatchObject({
      "feedback.kind": "broken",
      "feedback.impact": "worked_around",
      "feedback.tool": "search_errors",
    });
  });

  it("adds no tool when Sentry has no DSN", async () => {
    initSentry(undefined);

    const names = await withClient(async (mcp) =>
      (await mcp.listTools()).tools.map((tool) => tool.name),
    );

    expect(names.length).toBeGreaterThan(0);
    expect(names).not.toContain(FEEDBACK_TOOL_NAME);
  });
});
