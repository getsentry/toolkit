/**
 * MCP Apps: what a host reads to render render_sentry_chart and
 * render_issue_chart inline. Each tool names the shared chart view in
 * `_meta.ui.resourceUri`, and that `ui://` resource reads back as a
 * self-contained HTML document with the MCP Apps mime type.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { buildServer } from "./server";
import type { Access } from "./access";
import type { ServerContext } from "./types";

vi.mock("@sentry/core/server", () => ({
  wrapMcpServerWithSentry: vi.fn((server) => server),
}));

const CHART_URI = "ui://sentry/chart/v8.html";
const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";

async function connect(access: Access[]) {
  const context: ServerContext = {
    accessToken: "test-token",
    grantedAccess: new Set(access),
    constraints: { organizationSlug: null, projectSlug: null },
    sentryHost: "sentry.io",
  };
  const server = buildServer({ context });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "mcp-apps-host", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    client,
    async [Symbol.asyncDispose]() {
      await client.close();
      await server.close();
    },
  };
}

describe("MCP Apps chart view", () => {
  it.each(["render_sentry_chart", "render_issue_chart"])(
    "links %s to the chart view in tools/list",
    async (name) => {
      await using session = await connect(["inspect"]);
      const { tools } = await session.client.listTools();
      const chartTool = tools.find((tool) => tool.name === name);

      expect(chartTool?._meta).toEqual({
        ui: { resourceUri: CHART_URI },
        "openai/outputTemplate": CHART_URI,
      });
    },
  );

  it("lists and reads the view as a self-contained HTML document", async () => {
    await using session = await connect(["inspect"]);

    expect(session.client.getServerCapabilities()?.resources).toEqual({
      listChanged: false,
    });
    const { resources } = await session.client.listResources();
    expect(resources).toEqual([
      expect.objectContaining({ uri: CHART_URI, mimeType: MCP_APP_MIME_TYPE }),
    ]);

    const { contents } = await session.client.readResource({ uri: CHART_URI });
    expect(contents).toHaveLength(1);
    const [view] = contents;
    expect(view).toMatchObject({
      uri: CHART_URI,
      mimeType: MCP_APP_MIME_TYPE,
      _meta: { ui: { csp: {}, prefersBorder: true } },
    });
    const html = view && "text" in view ? view.text : "";
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html.endsWith("</html>")).toBe(true);
  });

  it("lists no view when the session cannot call the chart tool", async () => {
    await using session = await connect(["project-management"]);
    const { tools } = await session.client.listTools();

    expect(tools.map((tool) => tool.name)).not.toContain("render_sentry_chart");
    const { resources } = await session.client.listResources();
    expect(resources.map((resource) => resource.uri)).not.toContain(CHART_URI);
  });
});
