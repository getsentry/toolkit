/**
 * `sentry mcp --commands` runs command tool calls through the CLI SDK. These run
 * real commands (`sentry api --dry-run`, argument errors, and calls against a
 * stubbed fetch), so no request leaves the process.
 */

import type { ServerContext } from "@sentry/mcp-core/types";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createCliCommandTools } from "../../../src/lib/mcp/command-surface.js";
import type { McpServerConfig } from "../../../src/lib/mcp/config.js";
import { __resetScopeLookupsForTests } from "../../../src/lib/target-scope.js";
import issueFixture from "../../fixtures/issue.json" with { type: "json" };
import { mockFetch, useTestConfigDir } from "../../helpers.js";

// The SDK loads only the route a call runs (`sdk-app.ts`); the full command
// tree must never load for a command tool call.
vi.mock("../../../src/app.js", () => {
  throw new Error("a command tool call loaded the full command tree (app.ts)");
});

const config = {
  sentryHost: "sentry.io",
  sentryProtocol: "https",
  readOnly: false,
} as McpServerConfig;

const context: ServerContext = { accessToken: "unused", constraints: {} };

function tools() {
  return createCliCommandTools({
    config,
    cwd: process.cwd(),
    getToken: async () => `sntryu_${"a".repeat(64)}`,
  });
}

/** Call the `sentry_<name>` tool. */
async function callTool(
  name: string,
  params: Record<string, unknown>,
  session: ServerContext = context,
): Promise<unknown> {
  const tool = tools()[`sentry_${name}`];
  if (!tool) {
    throw new Error(`sentry_${name} is not listed`);
  }
  return JSON.parse((await tool.handler(params, session)) as string);
}

/** Call the `sentry api` tool. */
function api(params: Record<string, unknown>): Promise<unknown> {
  return callTool("api", params);
}

describe("createCliCommandTools", () => {
  useTestConfigDir("mcp-command-surface-");

  test("runs a write call through the SDK with parsed flags", async () => {
    expect(
      await api({
        positional: ["organizations/acme/releases/"],
        flags: { method: "POST", "dry-run": true, field: ["version=1.0.0"] },
      }),
    ).toEqual({
      command: "api",
      result: {
        method: "POST",
        url: "https://sentry.io/api/0/organizations/acme/releases/",
        headers: { "content-type": "application/json" },
        body: { version: "1.0.0" },
      },
    });
  });

  test("runs a read call, with a boolean flag turned off", async () => {
    expect(
      await api({
        positional: ["organizations/"],
        flags: { "dry-run": true, verbose: false },
      }),
    ).toMatchObject({ result: { method: "GET", body: null } });
  });

  test("reports a failing command with its own message", async () => {
    await expect(
      api({
        positional: ["organizations/"],
        flags: { method: "BREW", "dry-run": true },
      }),
    ).rejects.toThrow(/`api` failed: .*BREW/);
  });
});

describe("createCliCommandTools in a project session", () => {
  useTestConfigDir("mcp-command-surface-scope-");
  const session: ServerContext = {
    accessToken: "unused",
    constraints: { organizationSlug: "acme", projectSlug: "web" },
  };
  let originalFetch: typeof fetch;
  let sent: string[];

  beforeEach(() => {
    __resetScopeLookupsForTests();
    sent = [];
    originalFetch = globalThis.fetch;
    globalThis.fetch = mockFetch(async (input, init) => {
      const path = new URL(new Request(input, init).url).pathname;
      sent.push(path);
      if (path.startsWith("/api/0/organizations/acme/shortids/API-1/")) {
        const project = { id: "2", slug: "api", name: "API" };
        return Response.json({
          organizationSlug: "acme",
          projectSlug: "api",
          groupId: "200",
          shortId: "API-1",
          group: { ...issueFixture, id: "200", shortId: "API-1", project },
        });
      }
      return Response.json({ detail: "Not found" }, { status: 404 });
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("refuses another project's issue with the SDK's scope error", async () => {
    await expect(
      callTool("issue_view", { positional: ["API-1"] }, session),
    ).rejects.toThrow(
      /`issue view` failed: .*Issue API-1 is outside this session's scope \(acme\/web\)/,
    );
  });

  test("refuses a sentry api path in another organization before sending it", async () => {
    await expect(
      callTool("api", { positional: ["organizations/other/"] }, session),
    ).rejects.toThrow(/outside this session's scope \(acme\/web\)/);
    expect(sent).toEqual([]);
  });
});
