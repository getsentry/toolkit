import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/server";
import {
  type Span,
  captureException,
  getActiveSpan,
  getClient,
  setUser,
  startSpan,
} from "@sentry/core";
import {
  createDefaultEvent,
  eventFixture,
  issueFixture,
  mswServer,
  organizationFixture,
  projectFixture,
} from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { MAX_TOOL_INPUT_ELEMENTS } from "@sentry/toolkit-core/mcp-limits";
import { ApiAuthenticationError } from "./api-client";
import { UserInputError } from "./errors";
import { apiServiceFromContext } from "./internal/tool-helpers/api";
import { structuredResult } from "./internal/tool-helpers/results";
import { buildServer } from "./server";
import type { Access } from "./access";
import { metricMonitor } from "./test-utils/metric-monitor";
import {
  getGeneratedTextFromStructuredContent,
  getStructuredContent,
  getTextContent,
} from "./test-utils/structured-content";
import type { GetIssueDetailsPayload } from "./tools/catalog/get-issue-details";
import { createExecuteTool } from "./tools/special/execute-tool";
import type { DescriptionContext, ToolConfig } from "./tools/types";
import type { CredentialRouter, ServerContext } from "./types";
import { LIB_VERSION } from "./version";

// These tests cover the search_sentry_tools/execute_sentry_tool gateway
// surface. server.all-tools.test.ts covers the default EXPOSE_ALL_TOOLS surface.
vi.mock("./tools/exposure", () => ({ EXPOSE_ALL_TOOLS: false }));

// Mock the Sentry core module
vi.mock("@sentry/core", () => ({
  setTag: vi.fn(),
  setTags: vi.fn(),
  setAttribute: vi.fn(),
  setAttributes: vi.fn(),
  setUser: vi.fn(),
  getActiveSpan: vi.fn(),
  startSpan: vi.fn(),
  withScope: vi.fn((callback) =>
    callback({
      addAttachment: vi.fn(),
      setContext: vi.fn(),
    }),
  ),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  getClient: vi.fn(),
  metrics: { count: vi.fn() },
}));

vi.mock("@sentry/core/server", () => ({
  wrapMcpServerWithSentry: vi.fn((server) => server),
}));

function createMockSpan() {
  return {
    setAttribute: vi.fn(),
    setAttributes: vi.fn(),
    setStatus: vi.fn(),
    recordException: vi.fn(),
  };
}

type MockSpan = ReturnType<typeof createMockSpan>;

let startedSpans: MockSpan[] = [];

/**
 * Helper to get registered tool names from an McpServer.
 * Uses the internal _registeredTools object which exists directly on McpServer instances.
 */
function getRegisteredToolNames(server: unknown): string[] {
  // _registeredTools is directly on the McpServer as an object
  const mcpServer = server as { _registeredTools?: Record<string, unknown> };
  const registeredTools = mcpServer._registeredTools;
  if (!registeredTools) {
    return [];
  }
  return Object.keys(registeredTools);
}

async function listRegisteredTools(server: ReturnType<typeof buildServer>) {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "server-test-client",
    version: "1.0.0",
  });

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    return (await client.listTools()).tools;
  } finally {
    await client.close();
    await server.close();
  }
}

async function callRegisteredTool(
  server: ReturnType<typeof buildServer>,
  name: string,
  args: Record<string, unknown>,
) {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "server-test-client",
    version: "1.0.0",
  });

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    return await client.callTool({ name, arguments: args });
  } finally {
    await client.close();
    await server.close();
  }
}

const DEFAULT_DIRECT_TOOL_NAMES = [
  "analyze_issue_with_seer",
  "execute_sentry_tool",
  "find_organizations",
  "find_projects",
  "get_sentry_resource",
  "search_errors",
  "search_issues",
  "search_logs",
  "search_metrics",
  "search_profiles",
  "search_replays",
  "search_sentry_tools",
  "search_traces",
  "update_issue",
].sort();

describe("buildServer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // No DSN by default, so submit_feedback_to_sentry_team stays hidden.
    vi.mocked(getClient).mockReturnValue(undefined);
    vi.mocked(getActiveSpan).mockReturnValue(undefined);
    startedSpans = [];
    vi.mocked(startSpan).mockImplementation(
      <T>(
        _options: Parameters<typeof startSpan>[0],
        callback: (span: Span) => T,
      ) => {
        const span = createMockSpan();
        startedSpans.push(span);
        return callback(span as unknown as Span);
      },
    );
  });

  const baseContext: ServerContext = {
    accessToken: "test-token",
    grantedAccess: new Set(["inspect", "triage", "project-management", "seer"]),
    constraints: {
      organizationSlug: null,
      projectSlug: null,
    },
    sentryHost: "sentry.io",
  };

  const createMockTool = (
    name: string,
    options: Partial<ToolConfig> = {},
  ): ToolConfig => ({
    name,
    title: `${name} title`,
    description: `${name} description`,
    inputSchema: {},
    access: ["inspect"],
    requiredScopes: [],
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true,
    },
    handler: async () => "result",
    ...options,
  });

  describe("upstream 401", () => {
    it("uses the token returned by onUpstreamUnauthorized for later calls", async () => {
      const seenTokens: string[] = [];
      const server = buildServer({
        context: {
          ...baseContext,
          accessToken: "expired-token",
          onUpstreamUnauthorized: async () => "fresh-token",
        },
        tools: {
          token_tool: createMockTool("token_tool", {
            handler: async (_params, context) => {
              seenTokens.push(context.accessToken);
              if (context.accessToken === "expired-token") {
                throw new ApiAuthenticationError("Unauthorized");
              }
              return "ok";
            },
          }),
        },
      });

      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      const client = new Client({
        name: "server-test-client",
        version: "1.0.0",
      });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        await client.callTool({ name: "token_tool", arguments: {} });
        await client.callTool({ name: "token_tool", arguments: {} });
      } finally {
        await client.close();
        await server.close();
      }

      expect(seenTokens).toEqual(["expired-token", "fresh-token"]);
    });

    const callRejectedTool = async (context: ServerContext) => {
      const server = buildServer({
        context,
        tools: {
          token_tool: createMockTool("token_tool", {
            handler: async () => {
              throw new ApiAuthenticationError("Unauthorized");
            },
          }),
        },
      });

      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      const client = new Client({
        name: "server-test-client",
        version: "1.0.0",
      });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        const result = await client.callTool({
          name: "token_tool",
          arguments: {},
        });
        const [content] = result.content as Array<{ text: string }>;
        return content?.text;
      } finally {
        await client.close();
        await server.close();
      }
    };

    it("tells a client that sent its own token to replace it", async () => {
      // Sentry-Bearer sessions have no grant to revoke and no refresh hook.
      const text = await callRejectedTool(baseContext);

      expect(text).toContain("**Access Token Rejected**");
      expect(text).toContain("Replace the token");
      expect(text).not.toContain("re-authorize");
    });

    it("leaves the session alone and says what Sentry wants on a challenge", async () => {
      const onUpstreamUnauthorized = vi.fn();
      const server = buildServer({
        context: { ...baseContext, onUpstreamUnauthorized },
        tools: {
          token_tool: createMockTool("token_tool", {
            handler: async () => {
              throw new ApiAuthenticationError("2FA required", "", {
                detail: {
                  code: "2fa-required",
                  message:
                    "Organization requires two-factor authentication to be enabled",
                  extra: {},
                },
              });
            },
          }),
        },
      });
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      const client = new Client({
        name: "server-test-client",
        version: "1.0.0",
      });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        const result = await client.callTool({
          name: "token_tool",
          arguments: {},
        });
        const [content] = result.content as Array<{ text: string }>;

        expect(content?.text).toContain("**Sentry Requires Action**");
        expect(content?.text).toContain(
          "Organization requires two-factor authentication to be enabled (`2fa-required`)",
        );
        expect(content?.text).toContain("enable two-factor authentication");
        expect(onUpstreamUnauthorized).not.toHaveBeenCalled();
        expect(content?.text).not.toContain("re-authorize");
      } finally {
        await client.close();
        await server.close();
      }
    });

    it("asks an OAuth session to re-authorize", async () => {
      const text = await callRejectedTool({
        ...baseContext,
        onUpstreamUnauthorized: () => {},
      });

      expect(text).toContain("**Authorization Expired**");
      expect(text).toContain("Please re-authorize to continue.");
    });
  });

  describe("credential routing", () => {
    /**
     * A router with one account per organization: `<org>-token`, refreshed
     * to `<org>-fresh`. Calls without an organization use `default`.
     */
    function createRouter() {
      const resolved: Array<string | null> = [];
      const refreshed: string[] = [];
      const tokens = new Map<string, string>();
      const router: CredentialRouter = {
        async resolve({ organizationSlug }) {
          resolved.push(organizationSlug);
          const id = organizationSlug ?? "default";
          // Resolve out of order so overlapping calls interleave.
          await new Promise((resolve) =>
            setTimeout(resolve, id === "org-a" ? 20 : 0),
          );
          return {
            id,
            accessToken: tokens.get(id) ?? `${id}-token`,
            refresh: async () => {
              refreshed.push(id);
              tokens.set(id, `${id}-fresh`);
              return `${id}-fresh`;
            },
          };
        },
        async list() {
          return [];
        },
      };
      return { router, resolved, refreshed };
    }

    async function withClient<T>(
      server: ReturnType<typeof buildServer>,
      fn: (client: Client) => Promise<T>,
    ): Promise<T> {
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "server-test-client", version: "1" });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        return await fn(client);
      } finally {
        await client.close();
        await server.close();
      }
    }

    const orgTool = (handler: ToolConfig["handler"]) =>
      createMockTool("org_tool", {
        inputSchema: {
          organizationSlug: z.string().optional(),
          issueUrl: z.string().optional(),
        },
        handler,
      });

    it("sends each overlapping call's request with its own account's token", async () => {
      const { router } = createRouter();
      const seen: Array<{ org: string; authorization: string | null }> = [];
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/:org/",
          ({ params, request }) => {
            seen.push({
              org: String(params["org"]),
              authorization: request.headers.get("authorization"),
            });
            return HttpResponse.json({
              id: "1",
              slug: params["org"],
              name: "Org",
            });
          },
        ),
      );
      const server = buildServer({
        context: { ...baseContext, credentialRouter: router },
        tools: {
          org_tool: orgTool(async (params, context) => {
            const org = await apiServiceFromContext(context).getOrganization(
              String(params["organizationSlug"]),
            );
            return org.slug;
          }),
        },
      });

      await withClient(server, (client) =>
        Promise.all(
          ["org-a", "org-b", "org-a", "org-b"].map((organizationSlug) =>
            client.callTool({
              name: "org_tool",
              arguments: { organizationSlug },
            }),
          ),
        ),
      );

      expect(seen).toHaveLength(4);
      for (const { org, authorization } of seen) {
        expect(authorization).toBe(`Bearer ${org}-token`);
      }
    });

    it("routes by the organization of a Sentry URL parameter", async () => {
      const { router, resolved } = createRouter();
      const tokens: string[] = [];
      const server = buildServer({
        context: { ...baseContext, credentialRouter: router },
        tools: {
          org_tool: orgTool(async (_params, context) => {
            tokens.push(context.accessToken);
            return "ok";
          }),
        },
      });

      await withClient(server, (client) =>
        client.callTool({
          name: "org_tool",
          arguments: { issueUrl: "https://org-b.sentry.io/issues/123/" },
        }),
      );

      expect(resolved).toEqual(["org-b"]);
      expect(tokens).toEqual(["org-b-token"]);
    });

    it("refreshes only the credential that got the 401", async () => {
      const { router, refreshed } = createRouter();
      const onUpstreamUnauthorized = vi.fn();
      const tokens: string[] = [];
      const server = buildServer({
        context: {
          ...baseContext,
          credentialRouter: router,
          onUpstreamUnauthorized,
        },
        tools: {
          org_tool: orgTool(async (_params, context) => {
            tokens.push(context.accessToken);
            if (context.accessToken === "org-b-token") {
              throw new ApiAuthenticationError("Unauthorized");
            }
            return "ok";
          }),
        },
      });

      await withClient(server, async (client) => {
        await client.callTool({
          name: "org_tool",
          arguments: { organizationSlug: "org-b" },
        });
        await client.callTool({
          name: "org_tool",
          arguments: { organizationSlug: "org-b" },
        });
        await client.callTool({
          name: "org_tool",
          arguments: { organizationSlug: "org-a" },
        });
      });

      expect(tokens).toEqual(["org-b-token", "org-b-fresh", "org-a-token"]);
      expect(refreshed).toEqual(["org-b"]);
      expect(onUpstreamUnauthorized).not.toHaveBeenCalled();
    });

    it("routes and refreshes the inner tool of execute_sentry_tool", async () => {
      const { router, resolved, refreshed } = createRouter();
      const registry: Record<string, ToolConfig> = {
        org_tool: orgTool(async (_params, context) => {
          if (context.accessToken === "org-b-token") {
            throw new ApiAuthenticationError("Unauthorized");
          }
          return "ok";
        }),
      };
      registry["execute_sentry_tool"] = createExecuteTool(() => registry);
      const server = buildServer({
        context: { ...baseContext, credentialRouter: router },
        tools: registry,
      });

      await withClient(server, (client) =>
        client.callTool({
          name: "execute_sentry_tool",
          arguments: {
            name: "org_tool",
            arguments: { organizationSlug: "org-b" },
          },
        }),
      );

      // The outer call targets no organization; the inner call targets org-b.
      expect(resolved).toEqual([null, "org-b"]);
      expect(refreshed).toEqual(["org-b"]);
    });
  });

  describe("cancellation", () => {
    const INTEGRATIONS_URL =
      "https://sentry.io/api/0/organizations/org/issues/1/integrations/";
    const NEXT_PAGE_LINK =
      '<https://sentry.io/>; rel="previous"; results="false"; cursor="0:0:1", ' +
      '<https://sentry.io/>; rel="next"; results="true"; cursor="0:100:0"';

    async function withClient<T>(
      server: ReturnType<typeof buildServer>,
      fn: (client: Client) => Promise<T>,
    ): Promise<T> {
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "server-test-client", version: "1" });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        return await fn(client);
      } finally {
        await client.close();
        await server.close();
      }
    }

    /** A tool whose handler outcome the test can await. */
    function trackedTool(
      name: string,
      run: (context: ServerContext) => Promise<unknown>,
    ) {
      let settle!: (outcome: PromiseSettledResult<unknown>) => void;
      const settled = new Promise<PromiseSettledResult<unknown>>((resolve) => {
        settle = resolve;
      });
      const tool = createMockTool(name, {
        handler: async (_params, context) => {
          try {
            const value = await run(context);
            settle({ status: "fulfilled", value });
            return "done";
          } catch (reason) {
            settle({ status: "rejected", reason });
            throw reason;
          }
        },
      });
      return { tool, settled };
    }

    it("aborts the in-flight request and fetches no further pages", async () => {
      const controller = new AbortController();
      let requests = 0;
      let inFlightAborted = false;
      mswServer.use(
        http.get(INTEGRATIONS_URL, async ({ request }) => {
          requests++;
          if (requests > 1) {
            // Cancel while the second page is in flight.
            controller.abort("client cancelled");
            await new Promise((resolve) => {
              if (request.signal.aborted) resolve(undefined);
              request.signal.addEventListener("abort", resolve);
            });
            inFlightAborted = true;
          }
          return HttpResponse.json([], {
            headers: { Link: NEXT_PAGE_LINK },
          });
        }),
      );
      const { tool, settled } = trackedTool("paged_tool", (context) =>
        apiServiceFromContext(context).listIssueIntegrations({
          organizationSlug: "org",
          issueId: "1",
        }),
      );
      const server = buildServer({
        context: baseContext,
        tools: { paged_tool: tool },
      });

      await withClient(server, async (client) => {
        await expect(
          client.callTool({ name: "paged_tool", arguments: {} }, undefined, {
            signal: controller.signal,
          }),
        ).rejects.toThrow();
        // MCP cancellation reasons can be strings, not AbortErrors.
        await expect(settled).resolves.toEqual({
          status: "rejected",
          reason: "client cancelled",
        });
      });

      expect(inFlightAborted).toBe(true);
      expect(requests).toBe(2);
      expect(captureException).not.toHaveBeenCalled();
    });

    it("stops retrying a failed request once the call is cancelled", async () => {
      const controller = new AbortController();
      let requests = 0;
      mswServer.use(
        http.get("https://sentry.io/api/0/organizations/org/", () => {
          requests++;
          // A 503 GET is retried after a backoff; cancel during it.
          controller.abort("client cancelled");
          return new HttpResponse(null, { status: 503 });
        }),
      );
      const { tool, settled } = trackedTool("retry_tool", (context) =>
        apiServiceFromContext(context).getOrganization("org"),
      );
      const router: CredentialRouter = {
        resolve: async () => ({ id: "default", accessToken: "routed-token" }),
        list: async () => [],
      };
      const server = buildServer({
        context: { ...baseContext, credentialRouter: router },
        tools: { retry_tool: tool },
      });

      await withClient(server, async (client) => {
        await expect(
          client.callTool({ name: "retry_tool", arguments: {} }, undefined, {
            signal: controller.signal,
          }),
        ).rejects.toThrow();
        await expect(settled).resolves.toMatchObject({ status: "rejected" });
      });

      expect(requests).toBe(1);
    });

    it("keeps other calls on the session running", async () => {
      const controller = new AbortController();
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let requests = 0;
      mswServer.use(
        http.get("https://sentry.io/api/0/organizations/org/", async () => {
          requests++;
          if (requests === 2) {
            controller.abort("client cancelled");
            release();
          }
          await released;
          return HttpResponse.json({ ...organizationFixture, slug: "org" });
        }),
      );
      const fetchOrganization = (context: ServerContext) =>
        apiServiceFromContext(context).getOrganization("org");
      const cancelled = trackedTool("cancelled_tool", fetchOrganization);
      const kept = trackedTool("kept_tool", fetchOrganization);
      const server = buildServer({
        context: baseContext,
        tools: { cancelled_tool: cancelled.tool, kept_tool: kept.tool },
      });

      const keptResult = await withClient(server, async (client) => {
        const [cancelledResult, keptResult] = await Promise.allSettled([
          client.callTool(
            { name: "cancelled_tool", arguments: {} },
            undefined,
            {
              signal: controller.signal,
            },
          ),
          client.callTool({ name: "kept_tool", arguments: {} }),
        ]);
        expect(cancelledResult.status).toBe("rejected");
        await cancelled.settled;
        return keptResult;
      });

      expect(keptResult).toMatchObject({
        status: "fulfilled",
        value: { content: [{ type: "text", text: "done" }] },
      });
      await expect(kept.settled).resolves.toMatchObject({
        status: "fulfilled",
      });
    });
  });

  describe("tool failure telemetry", () => {
    it("invokes the tool's onError hook when its handler throws", async () => {
      const onError = vi.fn();
      const server = buildServer({
        context: baseContext,
        tools: {
          boom_tool: createMockTool("boom_tool", {
            onError,
            handler: async () => {
              throw new UserInputError("nope");
            },
          }),
        },
      });

      await callRegisteredTool(server, "boom_tool", {});

      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(UserInputError);
    });

    it("invokes onError when a tool fails via execute_sentry_tool", async () => {
      const onError = vi.fn();
      const registry: Record<string, ToolConfig> = {
        boom_tool: createMockTool("boom_tool", {
          onError,
          handler: async () => {
            throw new UserInputError("nope");
          },
        }),
      };
      registry["execute_sentry_tool"] = createExecuteTool(() => registry);
      const server = buildServer({ context: baseContext, tools: registry });

      await callRegisteredTool(server, "execute_sentry_tool", {
        name: "boom_tool",
        arguments: {},
      });

      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(UserInputError);
    });
  });

  it("registers and executes tools with the SDK v2 server", async () => {
    const server = buildServer({
      context: baseContext,
      tools: {
        v2_tool: createMockTool("v2_tool", {
          inputSchema: { value: z.string() },
          handler: async ({ value }) => `v2:${String(value)}`,
        }),
      },
    });

    expect(server).toBeInstanceOf(McpServer);
    const registeredTools = (
      server as unknown as {
        _registeredTools: Record<
          string,
          {
            handler: (params: Record<string, unknown>) => Promise<unknown>;
          }
        >;
      }
    )._registeredTools;

    expect(registeredTools["v2_tool"]).toBeDefined();
    await expect(
      registeredTools["v2_tool"]?.handler({ value: "ok" }),
    ).resolves.toMatchObject({
      content: [{ type: "text", text: "v2:ok" }],
    });
  });

  it("defaults a missing organizationSlug to the only organization", async () => {
    const server = buildServer({ context: baseContext });

    const result = await callRegisteredTool(server, "search_issues", {
      query: "is:unresolved",
      period: "1h",
    });

    expect(result.isError).toBeFalsy();
    expect(getTextContent(result)).toContain(
      "https://sentry-mcp-evals.sentry.io/issues/",
    );
  });

  it("lists the organizations when a missing organizationSlug is ambiguous", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/",
        () =>
          HttpResponse.json([
            { id: "1", slug: "org-a", name: "A" },
            { id: "2", slug: "org-b", name: "B" },
          ]),
        { once: true },
      ),
    );
    const server = buildServer({ context: baseContext });

    const result = await callRegisteredTool(server, "search_issues", {
      query: "is:unresolved",
      period: "1h",
    });

    expect(result).toMatchObject({ isError: true });
    const text = getTextContent(result);
    expect(text).toContain(
      "`search_issues(organizationSlug='org-a', period='1h')`",
    );
    expect(text).toContain("Other available organizations: org-b");
  });

  it("caps tool input elements", async () => {
    const handler = vi.fn(
      async ({ items }: Record<string, unknown>) =>
        `count:${(items as string[]).length}`,
    );
    const createServer = () => {
      const tools = {
        list_tool: createMockTool("list_tool", {
          inputSchema: { items: z.array(z.string()) },
          handler,
        }),
      };
      return buildServer({ context: baseContext, tools });
    };

    // The `items` key counts as one element, so this lands exactly on the cap.
    const atLimit = Array.from(
      { length: MAX_TOOL_INPUT_ELEMENTS - 1 },
      () => "x",
    );
    const accepted = await callRegisteredTool(createServer(), "list_tool", {
      items: atLimit,
    });
    expect(accepted.isError).toBeFalsy();
    expect(getTextContent(accepted)).toBe(
      `count:${MAX_TOOL_INPUT_ELEMENTS - 1}`,
    );

    const rejected = await callRegisteredTool(createServer(), "list_tool", {
      items: [...atLimit, "x"],
    });
    expect(rejected).toMatchObject({ isError: true });
    expect(getTextContent(rejected)).toContain(
      `Invalid arguments for tool list_tool: arguments contain more than the maximum of ${MAX_TOOL_INPUT_ELEMENTS} elements`,
    );
    expect(handler).toHaveBeenCalledTimes(1);
  });

  describe("lone surrogates in tool output", () => {
    // Cutting 119 characters plus an emoji at 120 UTF-16 units keeps only the
    // emoji's high surrogate. Strict JSON parsers such as serde_json in Codex
    // reject that lone half and close the transport.
    const lock = "\u{1F512}";
    const cutText = `${"x".repeat(119)}${lock}`.slice(0, 120);
    const replacedText = `${"x".repeat(119)}�`;

    it("replaces a breadcrumb message cut inside an emoji", async () => {
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/events/latest/",
          () =>
            HttpResponse.json({
              ...eventFixture,
              entries: [
                {
                  type: "breadcrumbs",
                  data: {
                    values: [
                      {
                        timestamp: "2025-04-08T21:14:52.000Z",
                        category: "console",
                        level: "info",
                        message: `${"x".repeat(119)}${lock} required`,
                      },
                    ],
                  },
                },
              ],
            }),
          { once: true },
        ),
      );

      const result = await callRegisteredTool(
        buildServer({ context: baseContext }),
        "execute_sentry_tool",
        {
          name: "get_issue_breadcrumbs",
          arguments: {
            organizationSlug: "sentry-mcp-evals",
            issueId: "CLOUDFLARE-MCP-41",
          },
        },
      );

      const text = getTextContent(result);
      expect(text).toContain(`"message":"${replacedText}..."`);
      expect(text.isWellFormed()).toBe(true);
    });

    it("replaces them in structured and error output", async () => {
      const createServer = () =>
        buildServer({
          context: baseContext,
          tools: {
            structured_tool: createMockTool("structured_tool", {
              outputSchema: z.object({
                title: z.string(),
                previews: z.array(z.object({ preview: z.string() })),
              }),
              handler: async () =>
                structuredResult({
                  title: "unchanged",
                  previews: [{ preview: "unchanged" }, { preview: cutText }],
                }),
            }),
            failing_tool: createMockTool("failing_tool", {
              handler: async () => {
                throw new UserInputError(cutText);
              },
            }),
          },
        });

      const structured = await callRegisteredTool(
        createServer(),
        "structured_tool",
        {},
      );
      expect(getStructuredContent(structured)).toEqual({
        title: "unchanged",
        previews: [{ preview: "unchanged" }, { preview: replacedText }],
      });
      expect(getTextContent(structured)).toBe(
        getGeneratedTextFromStructuredContent(structured),
      );

      const failed = await callRegisteredTool(
        createServer(),
        "failing_tool",
        {},
      );
      expect(failed).toMatchObject({ isError: true });
      expect(getTextContent(failed)).toContain(replacedText);
      expect(getTextContent(failed).isWellFormed()).toBe(true);
    });
  });

  describe("listed output schemas", () => {
    const createServer = () =>
      buildServer({
        context: baseContext,
        tools: {
          structured_tool: createMockTool("structured_tool", {
            outputSchema: z.object({
              status: z.string(),
              details: z.object({ count: z.number() }),
              totals: z.record(z.string(), z.number()),
            }),
            // `added` stands in for a field from a later deploy that a client's
            // cached tools/list does not have yet.
            handler: async () =>
              structuredResult({
                status: "ok",
                details: { count: 2, added: true },
                totals: { a: 1 },
                added: "new",
              }),
          }),
        },
      });

    it("leave objects open and keep record value schemas", async () => {
      const [tool] = await listRegisteredTools(createServer());
      expect(tool?.outputSchema).toEqual({
        $schema: expect.any(String),
        type: "object",
        properties: {
          status: { type: "string" },
          details: {
            type: "object",
            properties: { count: { type: "number" } },
            required: ["count"],
          },
          totals: {
            type: "object",
            propertyNames: { type: "string" },
            additionalProperties: { type: "number" },
          },
        },
        required: ["status", "details", "totals"],
      });
    });

    it("let a client accept fields its listed schema lacks", async () => {
      const server = createServer();
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "cached-list", version: "1.0.0" });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      let result: Awaited<ReturnType<typeof client.callTool>>;
      try {
        // the client validates results only against a schema it has listed
        await client.listTools();
        result = await client.callTool({ name: "structured_tool" });
      } finally {
        await client.close();
        await server.close();
      }
      expect(getStructuredContent(result)).toMatchObject({
        added: "new",
        details: { count: 2, added: true },
      });
    });

    // One tool across two deploys; the later one adds an enum value.
    const createDeploy = (statuses: [string, ...string[]]) =>
      buildServer({
        context: baseContext,
        tools: {
          enum_tool: createMockTool("enum_tool", {
            outputSchema: z.object({
              entries: z.array(
                z.discriminatedUnion("status", [
                  z.object({ status: z.literal("found"), id: z.string() }),
                  z.object({ status: z.enum(statuses), id: z.string() }),
                ]),
              ),
            }),
            handler: async () =>
              structuredResult({
                entries: [
                  { status: "found", id: "a" },
                  { status: statuses.at(-1) ?? "", id: "b" },
                ],
              }),
          }),
        },
      });

    it("list enum values as examples and discriminated unions as anyOf", async () => {
      const [tool] = await listRegisteredTools(createDeploy(["missing"]));
      expect(tool?.outputSchema).toMatchObject({
        properties: {
          entries: {
            items: {
              anyOf: [
                { properties: { status: { const: "found" } } },
                {
                  properties: {
                    status: { type: "string", examples: ["missing"] },
                  },
                },
              ],
            },
          },
        },
      });
      expect(JSON.stringify(tool?.outputSchema)).not.toMatch(/"enum"|"oneOf"/);
    });

    it("let a client accept enum values its listed schema lacks", async () => {
      const client = new Client({ name: "cached-list", version: "1.0.0" });
      const connect = async (server: ReturnType<typeof buildServer>) => {
        const [clientTransport, serverTransport] =
          InMemoryTransport.createLinkedPair();
        await server.connect(serverTransport);
        await client.connect(clientTransport);
        return server;
      };

      // The client keeps the validators from its last tools/list across
      // reconnects, as it does across a deploy.
      const before = await connect(createDeploy(["missing"]));
      await client.listTools();
      await client.close();
      await before.close();

      const after = await connect(createDeploy(["missing", "added"]));
      let result: Awaited<ReturnType<typeof client.callTool>>;
      try {
        result = await client.callTool({ name: "enum_tool" });
      } finally {
        await client.close();
        await after.close();
      }
      // "found" also matches the opened enum arm, which oneOf would reject
      expect(getStructuredContent(result)).toEqual({
        entries: [
          { status: "found", id: "a" },
          { status: "added", id: "b" },
        ],
      });
    });
  });

  describe("telemetry context", () => {
    it("generates compatibility text for structured-only tool output", async () => {
      const server = buildServer({
        context: baseContext,
        tools: {
          structured_tool: createMockTool("structured_tool", {
            outputSchema: z.object({
              status: z.string(),
              count: z.number(),
            }),
            handler: async () =>
              structuredResult({
                status: "ok",
                count: 2,
              }),
          }),
        },
      });

      const result = await callRegisteredTool(server, "structured_tool", {});
      const payload = getStructuredContent<{
        status: string;
        count: number;
      }>(result);

      expect(payload).toMatchInlineSnapshot(`
        {
          "count": 2,
          "status": "ok",
        }
      `);
      const text = getTextContent(result);
      // Compact JSON: indentation costs tokens for clients that send the
      // text to a model.
      expect(text).toBe('{"status":"ok","count":2}');
      expect(JSON.parse(text)).toEqual(payload);
    });

    it("records the UTF-8 byte size of the result text on the tool span", async () => {
      const span = createMockSpan();
      vi.mocked(getActiveSpan).mockReturnValue(span as unknown as Span);
      const server = buildServer({
        context: baseContext,
        tools: {
          text_tool: createMockTool("text_tool", {
            // "é" is 2 bytes and "🙂" is 4 bytes in UTF-8.
            handler: async () => [
              { type: "text", text: "café" },
              { type: "text", text: "🙂" },
            ],
          }),
        },
      });

      await callRegisteredTool(server, "text_tool", {});

      expect(span.setAttribute).toHaveBeenCalledWith(
        "gen_ai.tool.call.result.size",
        9,
      );
    });

    it("records the result size of a formatted tool error", async () => {
      const span = createMockSpan();
      vi.mocked(getActiveSpan).mockReturnValue(span as unknown as Span);
      const server = buildServer({
        context: baseContext,
        tools: {
          boom_tool: createMockTool("boom_tool", {
            handler: async () => {
              throw new UserInputError("nope");
            },
          }),
        },
      });

      const result = await callRegisteredTool(server, "boom_tool", {});

      expect(span.setAttribute).toHaveBeenCalledWith(
        "gen_ai.tool.call.result.size",
        Buffer.byteLength(getTextContent(result), "utf8"),
      );
    });

    it("sets user ID and IP address together for tool calls", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          userId: "user-123",
          userIpAddress: "192.0.2.1",
        },
        tools: {
          example_tool: createMockTool("example_tool", {
            annotations: {
              readOnlyHint: true,
              destructiveHint: false,
              openWorldHint: true,
            },
          }),
        },
      });
      const registeredTools = (
        server as unknown as {
          _registeredTools: Record<
            string,
            {
              handler: (
                params: Record<string, unknown>,
                extra: unknown,
              ) => Promise<unknown>;
            }
          >;
        }
      )._registeredTools;

      const exampleTool = registeredTools["example_tool"];
      assert(exampleTool, "example_tool was not registered");
      await exampleTool.handler({}, {});

      expect(setUser).toHaveBeenCalledWith({
        id: "user-123",
        ip_address: "192.0.2.1",
      });
    });
  });

  describe("experimental tool filtering", () => {
    // Note: Experimental filtering is applied consistently to both default and custom tools.
    // Tools marked with `experimental: true` are only shown when `experimentalMode: true`.
    // Tools marked with `hideInExperimentalMode: true` are hidden when `experimentalMode: true`.

    it("filters experimental custom tools when experimentalMode is false", () => {
      // Experimental filtering applies to all tools, including custom ones
      const server = buildServer({
        context: baseContext,
        experimentalMode: false,
        tools: {
          regular_tool: createMockTool("regular_tool"),
          experimental_tool: createMockTool("experimental_tool", {
            experimental: true,
          }),
        },
      });

      const toolNames = getRegisteredToolNames(server);
      // Regular tool should be visible, experimental tool should be hidden
      expect(toolNames).toContain("regular_tool");
      expect(toolNames).not.toContain("experimental_tool");
    });

    it("includes all tools with experimentalMode enabled", () => {
      const server = buildServer({
        context: baseContext,
        experimentalMode: true,
        tools: {
          regular_tool: createMockTool("regular_tool"),
          experimental_tool: createMockTool("experimental_tool", {
            experimental: true,
          }),
        },
      });

      const toolNames = getRegisteredToolNames(server);
      expect(toolNames).toContain("regular_tool");
      expect(toolNames).toContain("experimental_tool");
    });

    it("does not filter tools with experimental: false", () => {
      const server = buildServer({
        context: baseContext,
        tools: {
          tool_with_false: createMockTool("tool_with_false", {
            experimental: false,
          }),
          tool_without_flag: createMockTool("tool_without_flag"),
        },
      });

      const toolNames = getRegisteredToolNames(server);
      expect(toolNames).toContain("tool_with_false");
      expect(toolNames).toContain("tool_without_flag");
    });
  });

  describe("capability-based tool filtering", () => {
    it("hides tools when project lacks required capabilities", () => {
      const server = buildServer({
        experimentalMode: true,
        context: {
          ...baseContext,
          constraints: {
            organizationSlug: "test-org",
            projectSlug: "test-project",
            projectCapabilities: {
              profiles: false,
              replays: false,
              logs: false,
              traces: false,
            },
          },
        },
        tools: {
          tool_with_caps: createMockTool("tool_with_caps", {
            requiredCapabilities: ["profiles"],
          }),
          tool_without_caps: createMockTool("tool_without_caps"),
        },
      });

      const toolNames = getRegisteredToolNames(server);
      // Tool with unmet capability requirement should be hidden
      expect(toolNames).not.toContain("tool_with_caps");
      // Tool without capability requirements should be visible
      expect(toolNames).toContain("tool_without_caps");
    });

    it("shows tools when project has required capabilities", () => {
      const server = buildServer({
        experimentalMode: true,
        context: {
          ...baseContext,
          constraints: {
            organizationSlug: "test-org",
            projectSlug: "test-project",
            projectCapabilities: {
              profiles: true,
              replays: false,
              logs: false,
              traces: true,
            },
          },
        },
        tools: {
          profile_tool: createMockTool("profile_tool", {
            requiredCapabilities: ["profiles"],
          }),
          trace_tool: createMockTool("trace_tool", {
            requiredCapabilities: ["traces"],
          }),
          replay_tool: createMockTool("replay_tool", {
            requiredCapabilities: ["replays"],
          }),
        },
      });

      const toolNames = getRegisteredToolNames(server);
      // Tools with met capability requirements should be visible
      expect(toolNames).toContain("profile_tool");
      expect(toolNames).toContain("trace_tool");
      // Tool with unmet capability requirement should be hidden
      expect(toolNames).not.toContain("replay_tool");
    });

    it("shows all tools when capabilities are unknown (fail-open)", () => {
      const server = buildServer({
        experimentalMode: true,
        context: {
          ...baseContext,
          constraints: {
            organizationSlug: "test-org",
            projectSlug: "test-project",
            projectCapabilities: null, // Capabilities unknown
          },
        },
        tools: {
          tool_with_caps: createMockTool("tool_with_caps", {
            requiredCapabilities: ["profiles"],
          }),
          tool_without_caps: createMockTool("tool_without_caps"),
        },
      });

      const toolNames = getRegisteredToolNames(server);
      // All tools should be visible when capabilities are unknown (fail-open)
      expect(toolNames).toContain("tool_with_caps");
      expect(toolNames).toContain("tool_without_caps");
    });

    it("shows all tools when no project constraint is active", () => {
      const server = buildServer({
        experimentalMode: true,
        context: {
          ...baseContext,
          constraints: {
            organizationSlug: "test-org",
            projectSlug: null, // No project constraint
            projectCapabilities: null,
          },
        },
        tools: {
          tool_with_caps: createMockTool("tool_with_caps", {
            requiredCapabilities: ["profiles"],
          }),
          tool_without_caps: createMockTool("tool_without_caps"),
        },
      });

      const toolNames = getRegisteredToolNames(server);
      // All tools should be visible when no project constraint is active
      expect(toolNames).toContain("tool_with_caps");
      expect(toolNames).toContain("tool_without_caps");
    });

    it("requires all capabilities when tool has multiple requirements", () => {
      const server = buildServer({
        experimentalMode: true,
        context: {
          ...baseContext,
          constraints: {
            organizationSlug: "test-org",
            projectSlug: "test-project",
            projectCapabilities: {
              profiles: true,
              replays: false, // One capability missing
              logs: false,
              traces: true,
            },
          },
        },
        tools: {
          multi_cap_tool: createMockTool("multi_cap_tool", {
            requiredCapabilities: ["profiles", "replays"],
          }),
        },
      });

      const toolNames = getRegisteredToolNames(server);
      // Tool should be hidden because not all required capabilities are present
      expect(toolNames).not.toContain("multi_cap_tool");
    });

    it("hides tools with unmet capabilities when experimentalMode is false", () => {
      const server = buildServer({
        experimentalMode: false,
        context: {
          ...baseContext,
          constraints: {
            organizationSlug: "test-org",
            projectSlug: "test-project",
            projectCapabilities: {
              profiles: false,
              replays: false,
              logs: false,
              traces: false,
            },
          },
        },
        tools: {
          tool_with_caps: createMockTool("tool_with_caps", {
            requiredCapabilities: ["profiles"],
          }),
          tool_without_caps: createMockTool("tool_without_caps"),
        },
      });

      const toolNames = getRegisteredToolNames(server);
      expect(toolNames).not.toContain("tool_with_caps");
      expect(toolNames).toContain("tool_without_caps");
    });
  });

  describe("hideInExperimentalMode filtering", () => {
    it("hides tools with hideInExperimentalMode when experimentalMode is true", () => {
      const server = buildServer({
        context: baseContext,
        experimentalMode: true,
        tools: {
          regular_tool: createMockTool("regular_tool"),
          hidden_in_experimental: createMockTool("hidden_in_experimental", {
            hideInExperimentalMode: true,
          }),
          experimental_tool: createMockTool("experimental_tool", {
            experimental: true,
          }),
        },
      });

      const toolNames = getRegisteredToolNames(server);
      // Regular tool should be visible
      expect(toolNames).toContain("regular_tool");
      // Tool marked hideInExperimentalMode should be hidden
      expect(toolNames).not.toContain("hidden_in_experimental");
      // Experimental tool should be visible in experimental mode
      expect(toolNames).toContain("experimental_tool");
    });

    it("shows tools with hideInExperimentalMode when experimentalMode is false", () => {
      const server = buildServer({
        context: baseContext,
        experimentalMode: false,
        tools: {
          regular_tool: createMockTool("regular_tool"),
          hidden_in_experimental: createMockTool("hidden_in_experimental", {
            hideInExperimentalMode: true,
          }),
        },
      });

      const toolNames = getRegisteredToolNames(server);
      // Both tools should be visible when not in experimental mode
      expect(toolNames).toContain("regular_tool");
      expect(toolNames).toContain("hidden_in_experimental");
    });

    it("correctly filters tools with both experimental and hideInExperimentalMode", () => {
      // This is an edge case - a tool shouldn't have both flags, but we test the behavior anyway
      const server = buildServer({
        context: baseContext,
        experimentalMode: true,
        tools: {
          both_flags: createMockTool("both_flags", {
            experimental: true,
            hideInExperimentalMode: true,
          }),
        },
      });

      const toolNames = getRegisteredToolNames(server);
      // hideInExperimentalMode takes precedence - tool should be hidden
      expect(toolNames).not.toContain("both_flags");
    });
  });

  describe("dynamic descriptions", () => {
    it("resolves function descriptions with context", () => {
      const dynamicDescription = vi.fn((ctx: DescriptionContext) =>
        ctx.experimentalMode
          ? "Experimental description"
          : "Normal description",
      );

      buildServer({
        context: baseContext,
        experimentalMode: true,
        tools: {
          dynamic_tool: createMockTool("dynamic_tool", {
            description: dynamicDescription,
          }),
        },
      });

      // The description function should be called with the correct context
      expect(dynamicDescription).toHaveBeenCalledWith(
        expect.objectContaining({
          experimentalMode: true,
          availableToolNames: expect.any(Set),
          directToolNames: expect.any(Set),
        }),
      );
      expect(
        dynamicDescription.mock.calls[0]?.[0].availableToolNames?.has(
          "dynamic_tool",
        ),
      ).toBe(true);
      expect(
        dynamicDescription.mock.calls[0]?.[0].directToolNames?.has(
          "dynamic_tool",
        ),
      ).toBe(true);
    });

    it("passes static descriptions unchanged", () => {
      // This test verifies that static string descriptions work as expected
      const server = buildServer({
        context: baseContext,
        experimentalMode: false,
        tools: {
          static_tool: createMockTool("static_tool", {
            description: "Static description",
          }),
        },
      });

      const toolNames = getRegisteredToolNames(server);
      expect(toolNames).toContain("static_tool");
    });
  });

  describe("experimental tool filtering with default tools", () => {
    // Test that experimental filtering works when using default tools (no custom tools provided)
    // We verify this by checking that the default tools are filtered correctly

    it("uses default tools when no custom tools provided", () => {
      const server = buildServer({
        context: baseContext,
      });

      const toolNames = getRegisteredToolNames(server);
      // whoami is available through the catalog, not as a direct tool.
      expect(toolNames).not.toContain("whoami");
      expect(toolNames).toContain("get_sentry_resource");
      expect(toolNames).not.toContain("get_issue_details");
      expect(toolNames).not.toContain("get_issue_breadcrumbs");
      expect(toolNames).not.toContain("get_trace_details");
      expect(toolNames).not.toContain("get_snapshot");
      expect(toolNames).not.toContain("get_snapshot_image");
      expect(toolNames).not.toContain("get_snapshot_details");
      expect(toolNames).toContain("search_sentry_tools");
      expect(toolNames).toContain("execute_sentry_tool");
      expect(toolNames.length).toBeGreaterThan(0);
    });

    it("includes catalog gateway tools when experimentalMode is false", () => {
      const server = buildServer({
        context: baseContext,
        experimentalMode: false,
      });

      const toolNames = getRegisteredToolNames(server);
      // Should still have tools, including get_sentry_resource in stable mode
      expect(toolNames).not.toContain("whoami");
      expect(toolNames).toContain("get_sentry_resource");
      expect(toolNames).not.toContain("get_issue_details");
      expect(toolNames).not.toContain("get_trace_details");
      expect(toolNames).toContain("search_sentry_tools");
      expect(toolNames).toContain("execute_sentry_tool");
    });

    it("includes all default tools when experimentalMode is true", () => {
      const server = buildServer({
        context: baseContext,
        experimentalMode: true,
      });

      const toolNames = getRegisteredToolNames(server);
      // whoami is available through the catalog, not as a direct tool.
      expect(toolNames).not.toContain("whoami");
      expect(toolNames).toContain("get_sentry_resource");
      expect(toolNames).not.toContain("get_issue_details");
      expect(toolNames).not.toContain("get_trace_details");
      expect(toolNames).toContain("search_sentry_tools");
      expect(toolNames).toContain("execute_sentry_tool");
    });

    it("keeps get_sentry_resource available for legacy triage and seer access", () => {
      for (const grantedAccess of [["triage"], ["seer"]] as const) {
        const server = buildServer({
          context: {
            ...baseContext,
            grantedAccess: new Set(grantedAccess),
          },
        });

        const toolNames = getRegisteredToolNames(server);
        expect(toolNames).toContain("get_sentry_resource");
        expect(toolNames).not.toContain("get_issue_details");
      }
    });

    it("discloses exactly the top-level tools allowed by granted access through MCP tools/list", async () => {
      const server = buildServer({
        context: baseContext,
      });

      const registeredTools = await listRegisteredTools(server);
      const toolNames = registeredTools.map((tool) => tool.name).sort();

      expect(toolNames).toEqual(DEFAULT_DIRECT_TOOL_NAMES);
      expect(toolNames).toContain("search_sentry_tools");
      expect(toolNames).toContain("execute_sentry_tool");
      expect(toolNames).not.toContain("whoami");
      expect(toolNames).not.toContain("search_docs");
      expect(toolNames).not.toContain("get_doc");
      expect(toolNames).not.toContain("get_issue_details");
      expect(toolNames).not.toContain("get_trace_details");
      expect(toolNames).not.toContain("get_transaction_profile");
    });

    it("keeps docs tools catalog-only and executable under inspect and legacy docs grants", async () => {
      const cases: Array<{
        grantedAccess: ReadonlySet<Access>;
        expectedDirectTools: string[];
      }> = [
        {
          grantedAccess: new Set([
            "inspect",
            "triage",
            "project-management",
            "seer",
          ]),
          expectedDirectTools: DEFAULT_DIRECT_TOOL_NAMES,
        },
        {
          grantedAccess: new Set(["docs"]),
          expectedDirectTools: [
            "execute_sentry_tool",
            "find_organizations",
            "find_projects",
            "search_sentry_tools",
          ],
        },
      ] as const;

      await Promise.all(
        cases.map(async ({ grantedAccess, expectedDirectTools }) => {
          const listServer = buildServer({
            context: {
              ...baseContext,
              grantedAccess,
            },
          });
          const registeredTools = await listRegisteredTools(listServer);
          const toolNames = registeredTools.map((tool) => tool.name).sort();

          expect(toolNames).toEqual(expectedDirectTools);
          expect(toolNames).not.toContain("search_docs");
          expect(toolNames).not.toContain("get_doc");
          expect(toolNames).toContain("search_sentry_tools");
          expect(toolNames).toContain("execute_sentry_tool");

          const searchServer = buildServer({
            context: {
              ...baseContext,
              grantedAccess,
            },
          });
          const searchResult = await callRegisteredTool(
            searchServer,
            "search_sentry_tools",
            {
              query: "documentation",
              limit: 10,
            },
          );
          const payload = getStructuredContent<{
            results: Array<{ name: string }>;
          }>(searchResult);

          const catalogToolNames = payload.results.map((tool) => tool.name);
          expect(catalogToolNames).toContain("search_docs");
          expect(catalogToolNames).toContain("get_doc");

          const executeServer = buildServer({
            context: {
              ...baseContext,
              grantedAccess,
            },
          });
          const executeResult = await callRegisteredTool(
            executeServer,
            "execute_sentry_tool",
            {
              name: "get_doc",
              arguments: {
                path: "/product/rate-limiting.md",
              },
            },
          );

          expect(getTextContent(executeResult)).toContain(
            "# Project Rate Limits and Quotas",
          );
        }),
      );
    });

    it("keeps the same direct tool surface in experimental mode", async () => {
      const defaultServer = buildServer({
        context: baseContext,
      });
      const experimentalServer = buildServer({
        context: baseContext,
        experimentalMode: true,
      });

      const defaultToolNames = (await listRegisteredTools(defaultServer))
        .map((tool) => tool.name)
        .sort();
      const experimentalToolNames = (
        await listRegisteredTools(experimentalServer)
      )
        .map((tool) => tool.name)
        .sort();

      expect(experimentalToolNames).toEqual(defaultToolNames);
      expect(experimentalToolNames).toEqual(DEFAULT_DIRECT_TOOL_NAMES);
    });

    it("advertises snapshot image resources", async () => {
      const server = buildServer({
        context: baseContext,
      });

      const registeredTools = await listRegisteredTools(server);
      const getSentryResource = registeredTools.find(
        (tool) => tool.name === "get_sentry_resource",
      );

      expect(getSentryResource?.description).toContain("snapshot images");
    });

    it("does not advertise monitor resources when inspect tools are unavailable", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["triage"]),
        },
      });

      const registeredTools = await listRegisteredTools(server);
      const getSentryResource = registeredTools.find(
        (tool) => tool.name === "get_sentry_resource",
      );

      expect(getSentryResource?.description).toContain("replays");
      expect(getSentryResource?.description).not.toContain("monitors");
      expect(getSentryResource?.description).not.toContain(
        "- monitor: <monitorSlug>",
      );
    });

    it("does not recommend unavailable catalog tools in generated runtime guidance", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["triage"]),
        },
        experimentalMode: true,
      });

      const result = await callRegisteredTool(server, "get_sentry_resource", {
        url: "https://my-org.sentry.io/releases/v1.2.3/",
      });
      const text = getTextContent(result);

      expect(text).toContain(
        "- **Find releases**: Release listing is not available in this session",
      );
      expect(text).not.toContain("find_releases(");
    });

    it("keeps long-tail tools catalog-only by default", async () => {
      const server = buildServer({
        context: baseContext,
      });

      const toolNames = getRegisteredToolNames(server);

      expect(toolNames).not.toContain("create_project");
      expect(toolNames).not.toContain("find_releases");
      expect(toolNames).not.toContain("get_event_attachment");
      expect(toolNames).not.toContain("get_event_stacktrace");

      const result = await callRegisteredTool(server, "search_sentry_tools", {
        query: "create project",
        limit: 5,
      });
      const payload = getStructuredContent<{
        results: Array<{ name: string }>;
      }>(result);

      expect(payload.results.map((tool) => tool.name)).toContain(
        "create_project",
      );
    });

    it("keeps snapshot tools catalog-only while enforcing the inspect access gate", async () => {
      const withoutInspect = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["triage"]),
        },
      });
      const withoutInspectToolNames = getRegisteredToolNames(withoutInspect);
      expect(withoutInspectToolNames).not.toContain("get_snapshot");
      expect(withoutInspectToolNames).not.toContain("get_snapshot_image");
      expect(withoutInspectToolNames).not.toContain("get_latest_base_snapshot");

      const hiddenResult = await callRegisteredTool(
        withoutInspect,
        "search_sentry_tools",
        {
          query: "snapshot",
          limit: 10,
        },
      );
      const hiddenPayload = getStructuredContent<{
        results: Array<{ name: string }>;
      }>(hiddenResult);
      expect(hiddenPayload.results.map((tool) => tool.name)).not.toContain(
        "get_snapshot",
      );

      const withInspect = buildServer({
        context: baseContext,
      });
      const withInspectToolNames = getRegisteredToolNames(withInspect);
      expect(withInspectToolNames).not.toContain("get_snapshot");
      expect(withInspectToolNames).not.toContain("get_snapshot_image");
      expect(withInspectToolNames).not.toContain("get_latest_base_snapshot");

      const visibleResult = await callRegisteredTool(
        withInspect,
        "search_sentry_tools",
        {
          query: "snapshot",
          limit: 10,
        },
      );
      const visiblePayload = getStructuredContent<{
        results: Array<{ name: string }>;
      }>(visibleResult);
      const catalogToolNames = visiblePayload.results.map((tool) => tool.name);
      expect(catalogToolNames).toContain("get_snapshot");
      expect(catalogToolNames).toContain("get_snapshot_image");
      expect(catalogToolNames).toContain("get_latest_base_snapshot");
    });

    it("exposes catalog tools with conservative safety annotations", async () => {
      const server = buildServer({
        context: baseContext,
      });

      const registeredTools = await listRegisteredTools(server);
      const searchTools = registeredTools.find(
        (tool) => tool.name === "search_sentry_tools",
      );
      const executeTool = registeredTools.find(
        (tool) => tool.name === "execute_sentry_tool",
      );

      expect(searchTools).toMatchObject({
        name: "search_sentry_tools",
        outputSchema: {
          type: "object",
          properties: {
            query: { type: "string" },
            results: { type: "array" },
            notes: { type: "array" },
          },
          required: ["query", "results", "notes"],
        },
        annotations: {
          readOnlyHint: true,
          openWorldHint: false,
        },
      });
      expect(executeTool).toMatchObject({
        name: "execute_sentry_tool",
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          openWorldHint: true,
        },
      });
    });

    it("search_sentry_tools returns available tools with constrained schemas", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          constraints: {
            organizationSlug: "bound-org",
            projectSlug: null,
          },
        },
      });

      const result = await callRegisteredTool(server, "search_sentry_tools", {
        query: "replay",
        limit: 1,
      });
      const payload = getStructuredContent<{
        query: string;
        results: Array<
          {
            name: string;
            inputSchema: {
              properties?: Record<string, unknown>;
            };
          } & Record<string, unknown>
        >;
      }>(result);
      const [firstResult] = payload.results;
      assert(firstResult, "Expected at least one tool search result");

      expect(payload.query).toBe("replay");
      expect(getTextContent(result)).toBe(
        getGeneratedTextFromStructuredContent(result),
      );
      expect(getTextContent(result)).not.toContain("# Tool Search Results");
      expect(getTextContent(result)).not.toContain("```json");
      expect(firstResult.name).toBe("get_replay_details");
      expect(Object.keys(firstResult).sort()).toEqual([
        "annotations",
        "description",
        "inputSchema",
        "name",
      ]);
      expect(firstResult).not.toHaveProperty("requiredAccess");
      expect(firstResult).not.toHaveProperty("requiredScopes");
      expect(firstResult).not.toHaveProperty("access");
      expect(firstResult.inputSchema.properties).not.toHaveProperty(
        "organizationSlug",
      );
    });

    it("search_sentry_tools hides constraint-injected schema parameters", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          constraints: {
            organizationSlug: "sentry-mcp-evals",
            projectSlug: "cloudflare-mcp",
            regionUrl: "https://us.sentry.io",
          },
        },
      });

      const result = await callRegisteredTool(server, "search_sentry_tools", {
        query: "issues",
        limit: 10,
      });
      const payload = getStructuredContent<{
        results: Array<{
          name: string;
          inputSchema: {
            properties?: Record<string, unknown>;
          };
        }>;
      }>(result);
      const searchIssues = payload.results.find(
        (tool) => tool.name === "search_issues",
      );

      expect(searchIssues?.inputSchema.properties).not.toHaveProperty(
        "organizationSlug",
      );
      expect(searchIssues?.inputSchema.properties).not.toHaveProperty(
        "projectSlugOrId",
      );
      expect(searchIssues?.inputSchema.properties).not.toHaveProperty(
        "regionUrl",
      );
      expect(searchIssues?.inputSchema.properties).toHaveProperty("query");
    });

    it("search_sentry_tools includes catalog-only tools that are not directly registered", async () => {
      const server = buildServer({
        context: baseContext,
      });

      const toolNames = getRegisteredToolNames(server);
      expect(toolNames).not.toContain("get_issue_details");
      expect(toolNames).not.toContain("get_event_stacktrace");

      const result = await callRegisteredTool(server, "search_sentry_tools", {
        query: "event stacktrace",
        limit: 8,
      });
      const payload = getStructuredContent<{
        results: Array<{ name: string }>;
      }>(result);

      const resultNames = payload.results.map((tool) => tool.name);
      expect(resultNames).toContain("get_issue_details");
      expect(resultNames).toContain("get_event_stacktrace");
    });

    it("search_sentry_tools prefers agent conversation tools for legacy AI conversation phrasing", async () => {
      const server = buildServer({
        context: baseContext,
      });

      const result = await callRegisteredTool(server, "search_sentry_tools", {
        query: "ai conversations",
        limit: 5,
      });
      const payload = getStructuredContent<{
        results: Array<{ name: string }>;
      }>(result);
      const resultNames = payload.results.map((tool) => tool.name);

      expect(resultNames[0]).toBe("search_agent_conversations");
      expect(resultNames).toContain("search_ai_conversations");
    });

    it("search_sentry_tools includes whoami as a catalog-only foundational tool", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["inspect"]),
        },
      });

      const toolNames = getRegisteredToolNames(server);
      expect(toolNames).not.toContain("whoami");

      const result = await callRegisteredTool(server, "search_sentry_tools", {
        query: "authenticated user",
        limit: 10,
      });
      const payload = getStructuredContent<{
        results: Array<{ name: string }>;
      }>(result);

      expect(payload.results.map((tool) => tool.name)).toContain("whoami");
    });

    it("search_sentry_tools suggests feedback when no tool matches", async () => {
      vi.mocked(getClient).mockReturnValue({
        getDsn: () => ({ host: "o1.ingest.sentry.io" }),
      } as unknown as ReturnType<typeof getClient>);
      const server = buildServer({ context: baseContext });

      const result = await callRegisteredTool(server, "search_sentry_tools", {
        query: "zzzz qqqq",
      });
      const payload = getStructuredContent<{
        results: unknown[];
        notes: string[];
      }>(result);

      expect(payload.results).toEqual([]);
      expect(payload.notes).toMatchInlineSnapshot(`
        [
          "No Sentry tool matched. Try other keywords first. If no Sentry tool can do this task, report it to the Sentry MCP team with \`submit_feedback_to_sentry_team\`.",
        ]
      `);

      const matched = await callRegisteredTool(server, "search_sentry_tools", {
        query: "server version",
      });
      expect(getStructuredContent<{ notes: string[] }>(matched).notes).toEqual(
        [],
      );
    });

    it("search_sentry_tools omits the feedback note without a Sentry DSN", async () => {
      const server = buildServer({ context: baseContext });

      const result = await callRegisteredTool(server, "search_sentry_tools", {
        query: "zzzz qqqq",
      });

      expect(getStructuredContent<{ notes: string[] }>(result).notes).toEqual(
        [],
      );
    });

    it("discovers and executes Sentry MCP server information from the catalog", async () => {
      const searchServer = buildServer({
        context: baseContext,
      });

      const toolNames = getRegisteredToolNames(searchServer);
      expect(toolNames).not.toContain("get_sentry_mcp_info");

      const searchResult = await callRegisteredTool(
        searchServer,
        "search_sentry_tools",
        {
          query: "server version",
          limit: 8,
        },
      );
      const searchPayload = getStructuredContent<{
        results: Array<{ name: string }>;
      }>(searchResult);
      expect(searchPayload.results[0]?.name).toBe("get_sentry_mcp_info");

      const executeServer = buildServer({
        context: baseContext,
      });
      const executeResult = await callRegisteredTool(
        executeServer,
        "execute_sentry_tool",
        {
          name: "get_sentry_mcp_info",
          arguments: {},
        },
      );
      expect(getStructuredContent(executeResult)).toEqual({
        version: LIB_VERSION,
      });
    });

    it("search_sentry_tools omits unavailable non-inspect tools", async () => {
      const inspectSeerServer = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["inspect", "seer"]),
        },
      });
      for (const [toolName, grantedAccess] of [
        ["add_issue_note", ["triage"]],
        ["update_issue", ["triage"]],
        ["link_issue", ["triage"]],
        ["unlink_issue", ["triage"]],
        ["create_project", ["project-management"]],
        ["create_team", ["project-management"]],
        ["update_project", ["project-management"]],
        ["update_alert_rule", ["project-management"]],
        ["create_alert_rule", ["project-management"]],
        ["delete_alert_rule", ["project-management"]],
        ["create_dashboard", ["project-management"]],
        ["update_dashboard", ["project-management"]],
        ["delete_dashboard", ["project-management"]],
        ["create_metric_monitor", ["project-management"]],
        ["update_metric_monitor", ["project-management"]],
        ["delete_metric_monitor", ["project-management"]],
        ["add_team_to_project", ["project-management"]],
        ["remove_team_from_project", ["project-management"]],
        ["create_dsn", ["project-management"]],
        ["find_dsns", ["project-management"]],
      ] as const) {
        const grantedServer = buildServer({
          context: {
            ...baseContext,
            grantedAccess: new Set(grantedAccess),
          },
        });
        // oxlint-disable-next-line no-await-in-loop -- pairs with the shared-server call below, which takes one connection at a time
        const grantedResult = await callRegisteredTool(
          grantedServer,
          "search_sentry_tools",
          {
            query: toolName,
            limit: 10,
          },
        );
        const grantedPayload = getStructuredContent<{
          results: Array<{ name: string }>;
        }>(grantedResult);
        expect(grantedPayload.results.map((tool) => tool.name)).toContain(
          toolName,
        );

        // oxlint-disable-next-line no-await-in-loop -- callRegisteredTool connects the shared server, which takes one connection at a time
        const inspectSeerResult = await callRegisteredTool(
          inspectSeerServer,
          "search_sentry_tools",
          {
            query: toolName,
            limit: 10,
          },
        );
        const inspectSeerPayload = getStructuredContent<{
          results: Array<{ name: string }>;
        }>(inspectSeerResult);
        expect(
          inspectSeerPayload.results.map((tool) => tool.name),
        ).not.toContain(toolName);
      }
    });

    it.each([
      {
        name: "link_issue",
        arguments: {
          issueId: "CLOUDFLARE-MCP-41",
          externalIssueUrl: "https://github.com/example/repo/issues/42",
        },
      },
      {
        name: "unlink_issue",
        arguments: {
          issueId: "CLOUDFLARE-MCP-41",
          externalIssueUrl: "https://github.com/example/repo/issues/42",
        },
      },
      {
        name: "update_issue",
        arguments: { issueId: "CLOUDFLARE-MCP-41", status: "resolved" },
      },
      {
        name: "update_alert_rule",
        arguments: { ruleIdOrName: "123", status: "disabled" },
      },
      {
        name: "update_metric_monitor",
        arguments: { monitorId: "123", status: "disabled" },
      },
      {
        name: "delete_metric_monitor",
        arguments: { monitorId: "123" },
      },
    ])("execute_sentry_tool rejects unavailable $name", async (call) => {
      const server = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["inspect", "seer"]),
        },
      });

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: call.name,
        arguments: {
          organizationSlug: "sentry-mcp-evals",
          ...call.arguments,
        },
      });

      expect(result).toMatchObject({ isError: true });
      expect(getTextContent(result)).toContain(
        `Tool "${call.name}" is not available in this session`,
      );
    });

    it("execute_sentry_tool rejects missing access with unknown capabilities", async () => {
      const upstreamRequest = vi.fn(() =>
        HttpResponse.json(
          { detail: "You do not have permission to perform this action." },
          { status: 403 },
        ),
      );
      mswServer.use(
        http.get(
          "https://us.sentry.io/api/0/projects/test-org/test-project/profiling/profiles/:profileId/",
          upstreamRequest,
        ),
      );
      const context: ServerContext = {
        ...baseContext,
        grantedAccess: new Set(["docs"]),
        constraints: {
          organizationSlug: "test-org",
          projectSlug: "test-project",
          regionUrl: "https://us.sentry.io",
          projectCapabilities: null,
        },
      };
      const server = buildServer({ context });

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "get_profile_details",
        arguments: { profileId: "00000000000040008000000000000001" },
      });

      expect(result).toMatchObject({ isError: true });
      expect(getTextContent(result)).toContain(
        'Tool "get_profile_details" is not available in this session',
      );
      expect(upstreamRequest).not.toHaveBeenCalled();
    });

    it("search_sentry_tools and execute_sentry_tool enforce project capabilities by default", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          constraints: {
            organizationSlug: "sentry-mcp-evals",
            projectSlug: "cloudflare-mcp",
            projectCapabilities: {
              profiles: false,
              replays: false,
              logs: true,
              traces: true,
            },
          },
        },
      });

      const result = await callRegisteredTool(server, "search_sentry_tools", {
        query: "replay details",
        limit: 10,
      });
      const payload = getStructuredContent<{
        results: Array<{ name: string }>;
      }>(result);

      expect(payload.results.map((tool) => tool.name)).not.toContain(
        "get_replay_details",
      );
      const executeResult = await callRegisteredTool(
        server,
        "execute_sentry_tool",
        {
          name: "get_replay_details",
          arguments: {
            replayId: "7e07485f12f9416b8b1426260799b51f",
          },
        },
      );

      expect(executeResult).toMatchObject({ isError: true });
      expect(getTextContent(executeResult)).toContain(
        'Tool "get_replay_details" is not available in this session',
      );
    });

    it("execute_sentry_tool dispatches to an available tool", async () => {
      const server = buildServer({
        context: baseContext,
      });

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "find_organizations",
        arguments: {},
      });

      expect(getStructuredContent(result)).toEqual({
        organizations: [
          {
            slug: "sentry-mcp-evals",
            webUrl: "https://sentry.io/sentry-mcp-evals",
            regionUrl: "https://us.sentry.io",
          },
        ],
        hasMore: false,
        nextCursor: null,
      });
      expect(getTextContent(result)).toBe(
        getGeneratedTextFromStructuredContent(result),
      );
    });

    it.each([
      ["toolName", "arguments"],
      ["tool", "params"],
      ["tool_name", "args"],
    ])(
      "execute_sentry_tool accepts %s and %s aliases",
      async (nameKey, argumentsKey) => {
        const server = buildServer({
          context: baseContext,
        });

        const result = await callRegisteredTool(server, "execute_sentry_tool", {
          [nameKey]: "get_issue_details",
          [argumentsKey]: {
            organizationSlug: "sentry-mcp-evals",
            issueId: "CLOUDFLARE-MCP-41",
          },
        });

        expect(
          getStructuredContent<{ issue: { shortId: string } }>(result).issue
            .shortId,
        ).toBe("CLOUDFLARE-MCP-41");
      },
    );

    it("execute_sentry_tool explains a missing name", async () => {
      const server = buildServer({
        context: baseContext,
      });

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        arguments: {},
      });

      expect(result).toMatchObject({ isError: true });
      expect(getTextContent(result)).toContain(
        "Missing `name`. Pass the tool to run as `name`",
      );
    });

    it("execute_sentry_tool runs search_sentry_tools", async () => {
      const server = buildServer({
        context: baseContext,
      });

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "search_sentry_tools",
        arguments: { query: "issue details" },
      });

      const payload = getStructuredContent<{
        results: Array<{ name: string }>;
      }>(result);
      expect(payload.results.map((tool) => tool.name)).toContain(
        "get_issue_details",
      );
    });

    it("execute_sentry_tool does not run itself", async () => {
      const server = buildServer({
        context: baseContext,
      });

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "execute_sentry_tool",
        arguments: { name: "whoami" },
      });

      expect(result).toMatchObject({ isError: true });
      expect(getTextContent(result)).toContain(
        'Tool "execute_sentry_tool" is not available in this session',
      );
    });

    it("execute_sentry_tool dispatches to a catalog-only tool", async () => {
      const server = buildServer({
        context: baseContext,
      });

      const toolNames = getRegisteredToolNames(server);
      expect(toolNames).not.toContain("get_issue_details");

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "get_issue_details",
        arguments: {
          organizationSlug: "sentry-mcp-evals",
          issueId: "CLOUDFLARE-MCP-41",
        },
      });

      expect(
        getStructuredContent<{ issue: { shortId: string } }>(result).issue
          .shortId,
      ).toBe("CLOUDFLARE-MCP-41");
    });

    it.each([
      ["get_issue_activity", {}],
      ["add_issue_note", { text: "Investigating after the latest deploy." }],
    ] as const)(
      "execute_sentry_tool preserves attribution for %s",
      async (name, args) => {
        mswServer.use(
          http.post(
            "*/api/0/organizations/:org/issues/:issueId/notes/",
            ({ params }) => {
              expect(params["org"]).toBe("sentry-mcp-evals");
              return HttpResponse.json({
                id: "activity-1",
                commentId: "comment-1",
                type: "note",
                source: "mcp:claude",
                user: { name: "Jane Developer" },
                data: { text: "Investigating after the latest deploy." },
              });
            },
          ),
        );
        const server = buildServer({
          context: {
            ...baseContext,
            constraints: {
              organizationSlug: "sentry-mcp-evals",
              projectSlug: null,
            },
          },
        });

        const result = await callRegisteredTool(server, "execute_sentry_tool", {
          name,
          arguments: { issueId: "CLOUDFLARE-MCP-41", ...args },
        });

        expect(result.isError).not.toBe(true);
        expect(getTextContent(result)).toContain(
          "Jane Developer (Claude via MCP)",
        );
      },
    );

    it.each(["get_sentry_resource", "get_issue_details"])(
      "dispatches package selection through %s",
      async (toolName) => {
        const eventId = "7ca573c0f4814912aaa9bdc77d1a7d51";
        mswServer.use(
          http.get(
            `https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/6507376925/events/${eventId}/`,
            () =>
              HttpResponse.json({
                ...createDefaultEvent({ id: eventId, contexts: {} }),
                packages: { example: "1.2.3", unrelated: "9.9.9" },
                formatted: {
                  format: "json",
                  content: JSON.stringify({ message: "Synthetic event" }),
                },
              }),
          ),
        );
        const server = buildServer({
          experimentalMode: true,
          context: {
            ...baseContext,
            constraints: {
              organizationSlug: "sentry-mcp-evals",
              projectSlug: "CLOUDFLARE-MCP",
            },
          },
        });
        const result = await callRegisteredTool(server, "execute_sentry_tool", {
          name: toolName,
          arguments: {
            ...(toolName === "get_sentry_resource"
              ? { resourceType: "event", resourceId: eventId }
              : { eventId }),
            packageNames: ["example"],
          },
        });
        const payload = getStructuredContent<GetIssueDetailsPayload>(result);
        expect(payload.event.packageVersions).toEqual({
          metadataAvailable: true,
          packages: [
            {
              name: "example",
              status: "recorded",
              version: "1.2.3",
              truncated: false,
            },
          ],
        });
        expect(JSON.parse(getTextContent(result))).toEqual(payload);
        expect(result.isError).not.toBe(true);
        expect(getTextContent(result)).not.toContain("unrelated");
      },
    );

    it("rejects excessive package selection at the MCP boundary", async () => {
      const result = await callRegisteredTool(
        buildServer({ context: baseContext }),
        "get_sentry_resource",
        {
          resourceType: "event",
          resourceId: "7ca573c0f4814912aaa9bdc77d1a7d51",
          organizationSlug: "sentry-mcp-evals",
          packageNames: Array.from({ length: 11 }, (_, i) => `package${i}`),
        },
      );
      expect(result.isError).toBe(true);
    });

    it("execute_sentry_tool dispatches to catalog-only event stacktrace", async () => {
      const server = buildServer({
        context: baseContext,
      });

      const toolNames = getRegisteredToolNames(server);
      expect(toolNames).not.toContain("get_event_stacktrace");

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "get_event_stacktrace",
        arguments: {
          organizationSlug: "sentry-mcp-evals",
          issueId: "CLOUDFLARE-MCP-41",
        },
      });

      expect(result.structuredContent).toMatchObject({
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
      });
    });

    it("execute_sentry_tool dispatches to catalog-only issue user reports", async () => {
      const server = buildServer({
        context: baseContext,
      });

      const toolNames = getRegisteredToolNames(server);
      expect(toolNames).not.toContain("get_issue_user_reports");

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "get_issue_user_reports",
        arguments: {
          organizationSlug: "sentry-mcp-evals",
          issueId: "CLOUDFLARE-MCP-41",
        },
      });

      expect(result.structuredContent).toMatchObject({
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
      });
    });

    it("discovers and dispatches issue linking with injected constraints", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["triage"]),
          constraints: {
            organizationSlug: "sentry-mcp-evals",
            projectSlug: "CLOUDFLARE-MCP",
            regionUrl: "https://us.sentry.io",
          },
        },
      });
      const externalIssueUrl = "https://github.com/example/repo/issues/42";
      const issueEndpoint =
        "https://us.sentry.io/api/0/organizations/sentry-mcp-evals/issues/";
      const endpoint = `${issueEndpoint}${issueFixture.id}/integrations/`;
      const link = {
        id: "72",
        key: "example/repo#42",
        displayName: "example/repo#42",
        url: externalIssueUrl,
      };
      let linked = false;
      const requests = { resolve: 0, list: 0, link: 0, unlink: 0 };
      mswServer.use(
        http.get(`${issueEndpoint}${issueFixture.shortId}/`, () => {
          requests.resolve++;
          return HttpResponse.json(issueFixture);
        }),
        http.get(endpoint, () => {
          requests.list++;
          return HttpResponse.json([
            {
              id: "11",
              name: "example",
              domainName: "github.com/example",
              status: "active",
              provider: { key: "github", name: "GitHub" },
              externalIssues: linked ? [link] : [],
            },
          ]);
        }),
        http.put(`${endpoint}11/`, async ({ request }) => {
          requests.link++;
          expect(await request.json()).toEqual({
            externalIssue: externalIssueUrl,
          });
          const status = linked ? 200 : 201;
          linked = true;
          return HttpResponse.json({ ...link, integrationId: 11 }, { status });
        }),
        http.delete(`${endpoint}11/`, ({ request }) => {
          expect(new URL(request.url).searchParams.get("externalIssue")).toBe(
            "72",
          );
          requests.unlink++;
          linked = false;
          return new HttpResponse(null, { status: 204 });
        }),
      );
      for (const name of ["link_issue", "unlink_issue"]) {
        expect(getRegisteredToolNames(server)).not.toContain(name);
        // oxlint-disable-next-line no-await-in-loop -- each call changes the link state the next call checks
        const found = await callRegisteredTool(server, "search_sentry_tools", {
          query: name,
          limit: 1,
        });
        expect(getStructuredContent(found)).toMatchObject({
          results: [{ name }],
        });
      }
      for (const [name, status] of [
        ["link_issue", "linked"],
        ["link_issue", "already_linked"],
        ["unlink_issue", "not_linked"],
        ["unlink_issue", "not_linked"],
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- each call changes the link state the next call checks
        const result = await callRegisteredTool(server, "execute_sentry_tool", {
          name,
          arguments: {
            organizationSlug: "other-org",
            issueId: "CLOUDFLARE-MCP-41",
            externalIssueUrl,
          },
        });
        expect(result.isError).not.toBe(true);
        const payload = getStructuredContent(result);
        expect(payload).toMatchObject({
          organizationSlug: "sentry-mcp-evals",
          issueId: "CLOUDFLARE-MCP-41",
          status,
        });
        expect(JSON.parse(getTextContent(result))).toEqual(payload);
      }
      expect(requests).toEqual({ resolve: 4, list: 4, link: 2, unlink: 1 });
    });

    it("dispatches App linking with form fields and resolved project context", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["triage"]),
          constraints: {
            organizationSlug: "sentry-mcp-evals",
            regionUrl: "https://us.sentry.io",
          },
        },
      });
      const control = "https://sentry.io/api/0";
      const regional = "https://us.sentry.io/api/0";
      const orgPath = "/organizations/sentry-mcp-evals";
      const externalIssueUrl = "https://tracker.example/tickets/abc";
      mswServer.use(
        http.get(
          `${regional}${orgPath}/issues/${issueFixture.id}/external-issues/`,
          () => HttpResponse.json([]),
        ),
        http.get(`${control}${orgPath}/sentry-app-installations/`, () =>
          HttpResponse.json([
            {
              uuid: "installation",
              status: "installed",
              app: { uuid: "app", slug: "custom-tracker" },
            },
          ]),
        ),
        http.get(`${control}${orgPath}/sentry-app-components/`, () =>
          HttpResponse.json([
            {
              type: "issue-link",
              sentryApp: { uuid: "app", slug: "custom-tracker" },
              schema: {
                link: {
                  uri: "/link",
                  required_fields: [
                    { name: "issueId", type: "select", uri: "/search" },
                  ],
                },
              },
            },
          ]),
        ),
        http.get(
          `${control}/sentry-app-installations/installation/external-requests/`,
          ({ request }) => {
            const query = new URL(request.url).searchParams;
            expect(query.get("query")).toBe("opaque-id");
            expect(query.get("projectId")).toBe(
              String(issueFixture.project.id),
            );
            return HttpResponse.json({
              choices: [["opaque-id", "TICKET-42 Fix the error"]],
            });
          },
        ),
        http.post(
          `${control}/sentry-app-installations/installation/external-issue-actions/`,
          async ({ request }) => {
            expect(
              new URL(request.url).searchParams.get("expectedExternalIssueUrl"),
            ).toBe(externalIssueUrl);
            expect(await request.json()).toEqual({
              groupId: issueFixture.id,
              action: "link",
              uri: "/link",
              issueId: "opaque-id",
            });
            return HttpResponse.json(
              {
                id: "42",
                issueId: issueFixture.id,
                serviceType: "custom-tracker",
                displayName: "TICKET-42",
                webUrl: externalIssueUrl,
              },
              { status: 201 },
            );
          },
        ),
      );
      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "link_issue",
        arguments: {
          issueId: issueFixture.shortId,
          externalIssueUrl,
          appSlug: "custom-tracker",
          fields: { issueId: "opaque-id" },
        },
      });
      expect(result.isError).not.toBe(true);
      expect(getStructuredContent(result)).toMatchObject({
        status: "linked",
        externalIssue: {
          displayName: "TICKET-42",
          provider: "custom-tracker",
          url: externalIssueUrl,
        },
      });
    });

    it("execute_sentry_tool dispatches to catalog-only update_dsn", async () => {
      const server = buildServer({
        context: baseContext,
      });

      const toolNames = getRegisteredToolNames(server);
      expect(toolNames).not.toContain("update_dsn");

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "update_dsn",
        arguments: {
          organizationSlug: "sentry-mcp-evals",
          projectSlug: "cloudflare-mcp",
          keyId: "d20df0a1ab5031c7f3c7edca9c02814d",
          rateLimitWindow: 3600,
          rateLimitCount: 0,
        },
      });

      expect(getStructuredContent(result)).toMatchObject({
        dsn: { id: "d20df0a1ab5031c7f3c7edca9c02814d", rateLimit: null },
      });
    });

    it.each([
      ["find_metric_monitors", {}],
      ["get_metric_monitor_details", { monitorId: "123" }],
    ])(
      "discovers and dispatches %s with injected constraints",
      async (name, args) => {
        const server = buildServer({
          context: {
            ...baseContext,
            grantedAccess: new Set(["inspect"]),
            constraints: {
              organizationSlug: "sentry-mcp-evals",
              projectSlug: "cloudflare-mcp",
            },
          },
        });
        const endpoint =
          "https://sentry.io/api/0/organizations/sentry-mcp-evals/detectors/";
        const monitor = {
          ...metricMonitor,
          projectId: String(projectFixture.id),
        };
        mswServer.use(
          http.get(endpoint, ({ request }) => {
            const query = new URL(request.url).searchParams;
            expect(query.get("project")).toBe(monitor.projectId);
            expect(query.getAll("type")).toEqual(["metric_issue"]);
            return HttpResponse.json([monitor]);
          }),
          http.get(`${endpoint}123/`, () => HttpResponse.json(monitor)),
        );
        expect(getRegisteredToolNames(server)).not.toContain(name);
        const discovered = await callRegisteredTool(
          server,
          "search_sentry_tools",
          {
            query: name,
            limit: 1,
          },
        );
        expect(getStructuredContent(discovered)).toMatchObject({
          results: [{ name }],
        });

        const result = await callRegisteredTool(server, "execute_sentry_tool", {
          name,
          arguments: {
            organizationSlug: "other-org",
            projectSlug: "other-project",
            ...args,
          },
        });
        expect(result.isError).not.toBe(true);
        const expected = {
          id: "123",
          projectId: monitor.projectId,
          enabled: metricMonitor.enabled,
        };
        expect(getStructuredContent(result)).toMatchObject(
          name === "find_metric_monitors"
            ? { monitors: [expected] }
            : { monitor: expected },
        );
      },
    );

    it("discovers and dispatches Metric Monitor writes with injected constraints", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["project-management"]),
          constraints: {
            organizationSlug: "sentry-mcp-evals",
            projectSlug: "cloudflare-mcp",
          },
        },
      });
      const monitor = {
        ...metricMonitor,
        projectId: String(projectFixture.id),
      };
      const endpoint =
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/detectors/123/";
      const writes: string[] = [];
      mswServer.use(
        http.post(
          "https://sentry.io/api/0/organizations/sentry-mcp-evals/projects/cloudflare-mcp/detectors/",
          async ({ request }) => {
            writes.push("POST");
            expect(await request.json()).toMatchObject({
              type: "metric_issue",
              dataSources: [{ dataset: "events", timeWindow: 300 }],
            });
            return HttpResponse.json(
              { ...monitor, id: "124", enabled: true, workflowIds: [] },
              { status: 201 },
            );
          },
        ),
        http.get(endpoint, () => HttpResponse.json(monitor)),
        http.put(endpoint, async ({ request }) => {
          writes.push("PUT");
          expect(await request.json()).toMatchObject({ enabled: true });
          return HttpResponse.json({ ...monitor, enabled: true });
        }),
        http.delete(endpoint, () => {
          writes.push("DELETE");
          return new HttpResponse(null, { status: 204 });
        }),
      );
      for (const [name, args, expected] of [
        [
          "create_metric_monitor",
          {
            name: monitor.name,
            query: {
              dataset: "events",
              query: "level:error",
              aggregate: "count()",
              timeWindowSeconds: 300,
              eventTypes: ["error"],
            },
            config: { detectionType: "static" },
            conditionGroup: metricMonitor.conditionGroup,
          },
          {
            monitor: { id: "124", enabled: true, projectId: monitor.projectId },
          },
        ],
        [
          "update_metric_monitor",
          { monitorId: "123", status: "active" },
          {
            monitor: { id: "123", enabled: true, projectId: monitor.projectId },
          },
        ],
        [
          "delete_metric_monitor",
          { monitorId: "123" },
          { success: true, monitorId: "123" },
        ],
      ] as const) {
        expect(getRegisteredToolNames(server)).not.toContain(name);
        // oxlint-disable-next-line no-await-in-loop -- tool writes are recorded in order and checked against it
        const search = await callRegisteredTool(server, "search_sentry_tools", {
          query: name,
          limit: 1,
        });
        expect(getStructuredContent(search)).toMatchObject({
          results: [{ name }],
        });
        // oxlint-disable-next-line no-await-in-loop -- tool writes are recorded in order and checked against it
        const result = await callRegisteredTool(server, "execute_sentry_tool", {
          name,
          arguments: {
            organizationSlug: "other-org",
            projectSlug: "other-project",
            ...args,
          },
        });
        expect(result.isError).not.toBe(true);
        expect(getStructuredContent(result)).toMatchObject(expected);
      }
      expect(writes).toEqual(["POST", "PUT", "DELETE"]);
    });

    it("discovers and dispatches monitor environment deletion with injected constraints", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["project-management"]),
          constraints: {
            organizationSlug: "sentry-mcp-evals",
            projectSlug: "cloudflare-mcp",
          },
        },
      });
      expect(getRegisteredToolNames(server)).not.toContain(
        "delete_monitor_environment",
      );
      const discovered = await callRegisteredTool(
        server,
        "search_sentry_tools",
        { query: "delete_monitor_environment", limit: 1 },
      );
      expect(getStructuredContent(discovered)).toMatchObject({
        results: [
          {
            name: "delete_monitor_environment",
            inputSchema: { required: ["monitorSlug", "environment"] },
          },
        ],
      });
      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "delete_monitor_environment",
        arguments: {
          organizationSlug: "other-org",
          projectSlug: "other-project",
          monitorSlug: "nightly-import",
          environment: "production",
        },
      });
      expect(result.isError).not.toBe(true);
      expect(getStructuredContent(result)).toEqual({
        success: true,
        projectSlug: "cloudflare-mcp",
        monitorSlug: "nightly-import",
        environment: "production",
      });
    });

    it("execute_sentry_tool dispatches a catalog-only alert update with constrained organization", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["project-management"]),
          constraints: { organizationSlug: "sentry-mcp-evals" },
        },
      });
      const rule = {
        id: "123",
        name: "Notify backend team",
        enabled: true,
        config: { frequency: 30 },
      };
      let requestBody: unknown;
      const endpoint =
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/workflows/123/";
      mswServer.use(
        http.get(endpoint, () => HttpResponse.json(rule)),
        http.put(endpoint, async ({ request }) => {
          requestBody = await request.json();
          return HttpResponse.json({ ...rule, enabled: false });
        }),
      );

      expect(getRegisteredToolNames(server)).not.toContain("update_alert_rule");

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "update_alert_rule",
        arguments: {
          organizationSlug: "other-org",
          ruleIdOrName: "123",
          status: "disabled",
        },
      });

      expect(requestBody).toEqual({ name: rule.name, enabled: false });
      expect(getStructuredContent(result)).toMatchObject({
        alertRule: { id: "123", name: rule.name, enabled: false },
      });
    });

    it("discovers and dispatches the Alert lifecycle with constrained organization", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["project-management"]),
          constraints: { organizationSlug: "sentry-mcp-evals" },
        },
      });
      const endpoint =
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/workflows/";
      const writes: string[] = [];
      mswServer.use(
        http.post(endpoint, () => {
          writes.push("POST");
          return HttpResponse.json(
            {
              id: "123",
              name: "Prepared Alert",
              enabled: false,
              detectorIds: [],
            },
            { status: 201 },
          );
        }),
        http.delete(`${endpoint}123/`, () => {
          writes.push("DELETE");
          return new HttpResponse(null, { status: 204 });
        }),
      );
      for (const [name, args, expected] of [
        [
          "create_alert_rule",
          {
            name: "Prepared Alert",
            status: "disabled",
            detectorIds: [],
            actionFilters: [],
          },
          { alertRule: { id: "123", enabled: false, detectorIds: [] } },
        ],
        [
          "delete_alert_rule",
          { ruleId: "123" },
          { success: true, ruleId: "123" },
        ],
      ] as const) {
        expect(getRegisteredToolNames(server)).not.toContain(name);
        // oxlint-disable-next-line no-await-in-loop -- tool writes are recorded in order and checked against it
        const search = await callRegisteredTool(server, "search_sentry_tools", {
          query: name,
          limit: 1,
        });
        expect(getStructuredContent(search)).toMatchObject({
          results: [{ name, inputSchema: { properties: expect.any(Object) } }],
        });
        // oxlint-disable-next-line no-await-in-loop -- tool writes are recorded in order and checked against it
        const result = await callRegisteredTool(server, "execute_sentry_tool", {
          name,
          arguments: { organizationSlug: "other-org", ...args },
        });
        expect(result.isError).not.toBe(true);
        expect(getStructuredContent(result)).toMatchObject(expected);
      }
      expect(writes).toEqual(["POST", "DELETE"]);
    });

    it("discovers and dispatches alert options with injected project constraints", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["inspect"]),
          constraints: {
            organizationSlug: "sentry-mcp-evals",
            projectSlug: "cloudflare-mcp",
          },
        },
      });
      let requestedProject: string | null = null;
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/sentry-mcp-evals/detectors/",
          ({ request }) => {
            requestedProject = new URL(request.url).searchParams.get("project");
            return HttpResponse.json([]);
          },
        ),
      );
      expect(getRegisteredToolNames(server)).not.toContain("get_alert_options");
      const search = await callRegisteredTool(server, "search_sentry_tools", {
        query: "get_alert_options",
        limit: 1,
      });
      expect(getStructuredContent(search)).toMatchObject({
        results: [{ name: "get_alert_options" }],
      });
      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "get_alert_options",
        arguments: { section: "sources", projectSlug: "other-project" },
      });
      expect(requestedProject).toBe("4509109104082945");
      expect(getStructuredContent(result)).toEqual({
        section: "sources",
        sources: [],
        nextCursor: null,
      });
    });

    it("execute_sentry_tool dispatches to catalog-only whoami", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["inspect"]),
        },
      });

      const toolNames = getRegisteredToolNames(server);
      expect(toolNames).not.toContain("whoami");

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "whoami",
        arguments: {},
      });

      const payload = getStructuredContent<{
        user: {
          id: string;
          name: string | null;
          email: string;
        };
        sessionConstraints: null;
      }>(result);

      expect(payload).toMatchInlineSnapshot(`
        {
          "scopes": [
            "event:read",
            "org:read",
            "project:read",
          ],
          "sessionConstraints": null,
          "user": {
            "email": "test@example.com",
            "id": "123456",
            "name": "Test User",
          },
        }
      `);
      expect(getTextContent(result)).toBe(
        getGeneratedTextFromStructuredContent(result),
      );
    });

    it("execute_sentry_tool dispatches structured catalog results", async () => {
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/test-org/agents/conversations/",
          ({ request }) => {
            const url = new URL(request.url);
            expect(url.searchParams.get("query")).toBe("checkout");
            expect(url.searchParams.get("statsPeriod")).toBe("7d");
            expect(url.searchParams.get("per_page")).toBe("10");
            return HttpResponse.json([
              {
                conversationId: "conv-123",
                title: "Checkout worker timeouts",
                flow: ["triage-agent"],
                errors: 1,
                llmCalls: 2,
                toolCalls: 1,
                toolErrors: 0,
                totalTokens: 1200,
                totalCost: 0.012,
                startTimestamp: 1713805400000,
                endTimestamp: 1713805415000,
                traceCount: 1,
                traceIds: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
                firstInput: "What failed in checkout?",
                lastOutput: "The checkout worker is timing out.",
                user: {
                  id: "1",
                  email: "dev@example.com",
                  username: "dev",
                  ip_address: "127.0.0.1",
                },
                toolNames: ["search_events"],
              },
            ]);
          },
        ),
      );
      const server = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["inspect"]),
        },
      });

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "search_agent_conversations",
        arguments: {
          organizationSlug: "test-org",
          query: "checkout",
          period: "7d",
          limit: 10,
        },
      });
      const payload = getStructuredContent<{
        conversations: Array<{
          conversationId: string;
          sampleTraceIds: string[];
        }>;
      }>(result);

      expect(payload.conversations).toMatchObject([
        {
          conversationId: "conv-123",
          sampleTraceIds: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
        },
      ]);
      expect(getTextContent(result)).toBe(
        getGeneratedTextFromStructuredContent(result),
      );
    });

    it("execute_sentry_tool keeps deprecated agent conversation aliases callable", async () => {
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/test-org/agents/conversations/",
          () => HttpResponse.json([]),
        ),
        http.get(
          "https://sentry.io/api/0/organizations/test-org/agents/conversations/conv-123/",
          () =>
            HttpResponse.json({
              conversationId: "conv-123",
              title: null,
              spans: [],
            }),
        ),
      );
      const server = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["inspect"]),
        },
      });

      const searchResult = await callRegisteredTool(
        server,
        "execute_sentry_tool",
        {
          name: "search_ai_conversations",
          arguments: {
            organizationSlug: "test-org",
            period: "30d",
            limit: 10,
          },
        },
      );
      const searchPayload = getStructuredContent<{ count: number }>(
        searchResult,
      );

      expect(searchPayload.count).toBe(0);

      const detailsServer = buildServer({
        context: {
          ...baseContext,
          grantedAccess: new Set(["inspect"]),
        },
      });
      const detailsResult = await callRegisteredTool(
        detailsServer,
        "execute_sentry_tool",
        {
          name: "get_ai_conversation_details",
          arguments: {
            organizationSlug: "test-org",
            conversationId: "conv-123",
          },
        },
      );
      const detailsPayload = getStructuredContent<{ conversationId: string }>(
        detailsResult,
      );

      expect(detailsPayload.conversationId).toBe("conv-123");
    });

    it("execute_sentry_tool passes effective arguments to a catalog tool", async () => {
      const handler = vi.fn(async (params: unknown) => {
        const parsed = params as {
          organizationSlug: string;
          filter: string;
          nested: { limit: number };
        };
        return `${parsed.organizationSlug}:${parsed.filter}:${parsed.nested.limit}`;
      });
      const registry: Record<string, ToolConfig> = {};
      registry["fake_catalog_tool"] = createMockTool("fake_catalog_tool", {
        inputSchema: {
          organizationSlug: z.string(),
          filter: z.string(),
          nested: z.object({ limit: z.number() }),
        },
        handler,
      });
      registry["execute_sentry_tool"] = createExecuteTool(() => registry);
      const server = buildServer({
        context: {
          ...baseContext,
          constraints: {
            organizationSlug: "bound-org",
            projectSlug: null,
          },
        },
        tools: registry,
      });

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "fake_catalog_tool",
        arguments: {
          filter: "handled",
          nested: { limit: 3 },
        },
      });

      expect(getTextContent(result)).toBe("bound-org:handled:3");
      expect(handler).toHaveBeenCalledWith(
        {
          organizationSlug: "bound-org",
          filter: "handled",
          nested: { limit: 3 },
        },
        expect.any(Object),
      );
    });

    it("does not create a catalog child span for direct tool calls", async () => {
      const server = buildServer({
        context: baseContext,
        tools: {
          fake_catalog_tool: createMockTool("fake_catalog_tool", {
            handler: async () => "direct-result",
          }),
        },
      });

      const result = await callRegisteredTool(server, "fake_catalog_tool", {});

      expect(getTextContent(result)).toBe("direct-result");
      expect(startSpan).not.toHaveBeenCalled();
    });

    it("marks the catalog tool span as errored when execute_sentry_tool validation fails", async () => {
      const registry: Record<string, ToolConfig> = {};
      registry["fake_catalog_tool"] = createMockTool("fake_catalog_tool", {
        inputSchema: {
          requiredValue: z.string(),
        },
      });
      registry["execute_sentry_tool"] = createExecuteTool(() => registry);
      const server = buildServer({
        context: baseContext,
        tools: registry,
      });

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "fake_catalog_tool",
        arguments: {},
      });

      expect(result).toMatchObject({ isError: true });
      expect(getTextContent(result)).toContain(
        "Invalid arguments for fake_catalog_tool",
      );
      expect(startSpan).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({
            "gen_ai.tool.name": "fake_catalog_tool",
          }),
        }),
        expect.any(Function),
      );
      const span = startedSpans[0];
      expect(span?.setStatus).toHaveBeenCalledWith({ code: 2 });
      // Expected validation failures mark the span failed without recording an exception.
      expect(span?.recordException).not.toHaveBeenCalled();
    });

    it("execute_sentry_tool injects constrained arguments for catalog-only tools", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          constraints: {
            organizationSlug: "sentry-mcp-evals",
            projectSlug: null,
            regionUrl: "https://us.sentry.io",
          },
        },
      });

      const result = await callRegisteredTool(server, "execute_sentry_tool", {
        name: "get_issue_details",
        arguments: {
          issueId: "CLOUDFLARE-MCP-41",
        },
      });

      expect(
        getStructuredContent<{ issue: { shortId: string } }>(result).issue
          .shortId,
      ).toBe("CLOUDFLARE-MCP-41");
    });

    it("exposes catalog-only tool safety annotations through search_sentry_tools", async () => {
      const server = buildServer({
        context: baseContext,
      });

      const registeredToolNames = getRegisteredToolNames(server);
      expect(registeredToolNames).not.toContain("get_profile_details");

      const result = await callRegisteredTool(server, "search_sentry_tools", {
        query: "profile details",
        limit: 5,
      });
      const payload = getStructuredContent<{
        results: Array<{
          name: string;
          annotations: Record<string, unknown>;
        }>;
      }>(result);
      const getProfileDetailsTool = payload.results.find(
        (tool) => tool.name === "get_profile_details",
      );

      expect(getProfileDetailsTool).toMatchObject({
        name: "get_profile_details",
        annotations: {
          readOnlyHint: true,
          openWorldHint: true,
        },
      });
    });

    it("removes constrained organizationSlug from catalog tool schemas", async () => {
      const server = buildServer({
        context: {
          ...baseContext,
          constraints: {
            organizationSlug: "bound-org",
            projectSlug: null,
          },
        },
      });

      const result = await callRegisteredTool(server, "search_sentry_tools", {
        query: "replay details",
        limit: 1,
      });
      const payload = getStructuredContent<{
        results: Array<{
          name: string;
          inputSchema: {
            properties?: Record<string, unknown>;
          };
        }>;
      }>(result);
      const replayTool = payload.results[0];

      expect(replayTool?.name).toBe("get_replay_details");
      expect(
        Object.keys(replayTool?.inputSchema.properties ?? {}).sort(),
      ).toEqual([
        "categories",
        "endOffsetSeconds",
        "fresh",
        "limit",
        "regionUrl",
        "replayId",
        "replayUrl",
        "skip",
        "startOffsetSeconds",
      ]);
    });
  });
});
