import { createHash } from "node:crypto";
import { createMcpHandler } from "@modelcontextprotocol/server";
import {
  type ListSkillsResult,
  SKILLS_EXTENSION_ID,
} from "@modelcontextprotocol/server/ext/skills";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "./server";
import type { ToolConfig } from "./tools/types";
import type { ServerContext } from "./types";

const context: ServerContext = {
  accessToken: "test-token",
  sentryHost: "sentry.io",
  grantedAccess: new Set(["inspect"]),
  constraints: { organizationSlug: null, projectSlug: null },
};

const tools: Record<string, ToolConfig> = {
  static_tool: {
    name: "static_tool",
    title: "Static Tool",
    description: "A tool fixed for the lifetime of the server",
    inputSchema: {},
    access: ["inspect"],
    requiredScopes: [],
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
    handler: async () => "ok",
  },
};

const OTEL_SKILL_URI = "skill://opentelemetry/SKILL.md";

function modernRequest(method: string, params: Record<string, unknown> = {}) {
  return new Request("https://mcp.example.test/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(typeof params["uri"] === "string" && { "Mcp-Name": params["uri"] }),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

describe("agent skills", () => {
  let handler: ReturnType<typeof createMcpHandler>;

  async function call<T>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    const response = await handler.fetch(modernRequest(method, params));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: T; error?: unknown };
    expect(body.error).toBeUndefined();
    return body.result;
  }

  beforeEach(() => {
    handler = createMcpHandler(() => buildServer({ context, tools }), {
      keepAliveMs: 0,
    });
  });

  afterEach(async () => {
    await handler.close();
  });

  it("advertises the skills extension", async () => {
    const result = await call<{ capabilities: { extensions?: object } }>(
      "server/discover",
    );
    expect(result.capabilities.extensions).toHaveProperty(SKILLS_EXTENSION_ID);
  });

  it("lists the OpenTelemetry skill", async () => {
    const result = await call<ListSkillsResult>("skills/list");
    expect(result.skills).toContainEqual(
      expect.objectContaining({
        uri: OTEL_SKILL_URI,
        frontmatter: expect.objectContaining({ name: "opentelemetry" }),
      }),
    );
  });

  it("serves no skill with a sentry prefix, which MCP clients add", async () => {
    const { skills } = await call<ListSkillsResult>("skills/list");
    const names = skills.map((skill) => skill.frontmatter.name);
    expect(names.filter((name) => /^sentry\b/i.test(name))).toEqual([]);
  });

  it("serves every file that a skill lists, matching its digest", async () => {
    const { skills } = await call<ListSkillsResult>("skills/list");
    for (const skill of skills) {
      expect(skill.resources).not.toBe("dynamic");
      if (skill.resources === "dynamic") continue;
      for (const resource of skill.resources) {
        // oxlint-disable-next-line no-await-in-loop -- reads one file at a time so a failure names its URI
        const { contents } = await call<{ contents: { text: string }[] }>(
          "resources/read",
          { uri: resource.uri },
        );
        const digest = createHash("sha256")
          .update(contents[0]?.text ?? "", "utf8")
          .digest("hex");
        expect(`sha256:${digest}`, resource.uri).toBe(resource.digest);
      }
    }
  });
});
