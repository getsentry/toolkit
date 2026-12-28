import type { ExecutionContext, RateLimit } from "@cloudflare/workers-types";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DIRECT_AUTH_ASSERTION_TOKEN } from "../../test-utils/fetch-mock-setup";
import type { Env } from "../types";

const { sentryMetricsCount, sentrySetAttributes, sentrySetUser } = vi.hoisted(
  () => ({
    sentryMetricsCount: vi.fn(),
    sentrySetAttributes: vi.fn(),
    sentrySetUser: vi.fn(),
  }),
);

vi.mock("@sentry/cloudflare", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/cloudflare")>()),
  getActiveSpan: vi.fn(() => undefined),
  metrics: {
    count: sentryMetricsCount,
  },
  setAttributes: sentrySetAttributes,
  setUser: sentrySetUser,
}));

import {
  MAX_MCP_REQUEST_BODY_BYTES,
  MAX_TOOL_INPUT_ELEMENTS,
} from "@sentry/toolkit-core/mcp-limits";
import mcpHandler, { handleSentryBearerMcpRequest } from "./mcp-handler";
import {
  ACCESS_METHOD_ATTRIBUTE,
  OAUTH_GRANT_AGE_BUCKET_ATTRIBUTE,
  OAUTH_GRANT_REVOKED_REASON_ATTRIBUTE,
  OAUTH_UPSTREAM_EXPIRES_IN_BUCKET_ATTRIBUTE,
  UPSTREAM_KIND_ATTRIBUTE,
} from "../oauth/telemetry";

interface OAuthProps {
  id: string;
  clientId: string;
  accessToken: string;
  refreshToken: string;
  sessionStartedAt?: number;
  upstreamExpiresAt?: number;
  grantedAccess?: string[] | undefined;
  grantedSkills?: string[];
  grantedScopes?: string[];
  constraintOrganizationSlug?: string | null;
  constraintProjectSlug?: string | null;
}

const DEFAULT_OAUTH_PROPS: OAuthProps = {
  id: "test-user-123",
  clientId: "test-client",
  accessToken: "test-access-token",
  refreshToken: "test-refresh-token",
  grantedAccess: ["inspect", "docs"],
};

function createMcpContext(
  props: Partial<OAuthProps> = {},
): ExecutionContext & { props: OAuthProps } {
  return {
    waitUntil: vi.fn(),
    passThroughOnException: vi.fn(),
    props: {
      ...DEFAULT_OAUTH_PROPS,
      ...props,
    },
  };
}

function createMcpRequest(
  method: string,
  params: Record<string, unknown> = {},
  options: {
    path?: string;
    id?: number | string;
    bearerToken?: string;
    headers?: Record<string, string>;
  } = {},
): Request {
  const { path = "/mcp", id = 1, bearerToken } = options;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "CF-Connecting-IP": "192.0.2.1",
    Host: "localhost",
    ...options.headers,
  };
  if (bearerToken) {
    headers["Authorization"] = `Bearer ${bearerToken}`;
  }

  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      method,
      params,
      id,
    }),
  });
}

async function parseSSEResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  const dataLine = text.split("\n").find((line) => line.startsWith("data: "));
  if (!dataLine) {
    throw new Error(`No data line found in SSE response: ${text}`);
  }
  return JSON.parse(dataLine.slice(6)) as T;
}

function createTestEnv(): Env {
  return {
    COOKIE_SECRET: "test-cookie-secret-32-characters",
    SENTRY_CLIENT_ID: "test-client-id",
    SENTRY_CLIENT_SECRET: "test-client-secret",
    SENTRY_HOST: "sentry.io",
    OPENROUTER_API_KEY: "test-openrouter-key",
    OPENROUTER_MODEL: "openai/gpt-5.6-luna",
    EMBEDDED_AGENT_PROVIDER: "openrouter",
    OAUTH_KV: {} as KVNamespace,
    OAUTH_PROVIDER: {
      listUserGrants: vi.fn().mockResolvedValue({ items: [] }),
      revokeGrant: vi.fn().mockResolvedValue(undefined),
    } as unknown as Env["OAUTH_PROVIDER"],
  } as Env;
}

describe("MCP Handler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sentryMetricsCount.mockReset();
    sentrySetUser.mockReset();
  });

  describe("authentication", () => {
    it("should reject requests without auth context", async () => {
      const request = createMcpRequest("tools/list");
      const ctx: ExecutionContext = {
        waitUntil: () => {},
        passThroughOnException: () => {},
        props: undefined,
      };

      await expect(
        mcpHandler.fetch(request, createTestEnv(), ctx),
      ).rejects.toThrow("No authentication context");
    });

    it("should reject legacy tokens without grantedAccess", async () => {
      const now = Date.now();
      const request = createMcpRequest(
        "tools/list",
        {},
        {
          bearerToken: "test-user-123:legacy-grant-id:secret",
        },
      );
      const ctx = createMcpContext({
        grantedAccess: undefined,
        grantedScopes: ["org:read", "project:read"],
        sessionStartedAt: now - 2 * 24 * 60 * 60 * 1000,
        upstreamExpiresAt: now + 3 * 24 * 60 * 60 * 1000,
      });

      const response = await mcpHandler.fetch(request, createTestEnv(), ctx);

      expect(response.status).toBe(401);
      expect(await response.text()).toContain("re-authorize");
      expect(response.headers.get("WWW-Authenticate")).toContain(
        "invalid_token",
      );
      expect(sentryMetricsCount).toHaveBeenCalledWith(
        "app.oauth.grant_revoked",
        1,
        {
          attributes: expect.objectContaining({
            [OAUTH_GRANT_REVOKED_REASON_ATTRIBUTE]: "stale_props_no_refresh",
            [OAUTH_GRANT_AGE_BUCKET_ATTRIBUTE]: "1d_7d",
            [OAUTH_UPSTREAM_EXPIRES_IN_BUCKET_ATTRIBUTE]: "1d_7d",
          }),
        },
      );
    });

    it("should revoke and reject stale grants missing a refresh token", async () => {
      const now = Date.now();
      const request = createMcpRequest(
        "tools/list",
        {},
        {
          bearerToken: "test-user-123:specific-grant-id:secret",
        },
      );
      const ctx = createMcpContext({
        refreshToken: undefined as unknown as string,
        sessionStartedAt: now - 2 * 24 * 60 * 60 * 1000,
        upstreamExpiresAt: now + 3 * 24 * 60 * 60 * 1000,
      });
      const env = createTestEnv();

      const response = await mcpHandler.fetch(request, env, ctx);

      expect(response.status).toBe(401);
      expect(await response.text()).toContain("re-authorize");
      expect(response.headers.get("WWW-Authenticate")).toContain(
        "invalid_token",
      );
      expect(ctx.waitUntil).toHaveBeenCalled();
      expect(sentryMetricsCount).toHaveBeenCalledWith(
        "app.oauth.grant_revoked",
        1,
        {
          attributes: expect.objectContaining({
            [OAUTH_GRANT_REVOKED_REASON_ATTRIBUTE]: "stale_props_no_refresh",
            [OAUTH_GRANT_AGE_BUCKET_ATTRIBUTE]: "1d_7d",
            [OAUTH_UPSTREAM_EXPIRES_IN_BUCKET_ATTRIBUTE]: "1d_7d",
          }),
        },
      );

      await (ctx.waitUntil as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
      expect(env.OAUTH_PROVIDER.revokeGrant).toHaveBeenCalledTimes(1);
      expect(env.OAUTH_PROVIDER.revokeGrant).toHaveBeenCalledWith(
        "specific-grant-id",
        "test-user-123",
      );
      expect(env.OAUTH_PROVIDER.listUserGrants).not.toHaveBeenCalled();
    });

    it("targets the exact grant when multiple grants exist for the same client", async () => {
      const request = createMcpRequest(
        "tools/list",
        {},
        {
          bearerToken: "test-user-123:request-specific-grant:secret",
        },
      );
      const ctx = createMcpContext({
        refreshToken: undefined as unknown as string,
      });
      const env = createTestEnv();
      (
        env.OAUTH_PROVIDER.listUserGrants as ReturnType<typeof vi.fn>
      ).mockResolvedValue({
        items: [
          { id: "other-active-session-grant", clientId: "test-client" },
          { id: "request-specific-grant", clientId: "test-client" },
        ],
      });

      await mcpHandler.fetch(request, env, ctx);
      await (ctx.waitUntil as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];

      expect(env.OAUTH_PROVIDER.revokeGrant).toHaveBeenCalledExactlyOnceWith(
        "request-specific-grant",
        "test-user-123",
      );
    });

    it("skips revoke when bearer token is missing or malformed", async () => {
      const request = createMcpRequest("tools/list");
      const ctx = createMcpContext({
        refreshToken: undefined as unknown as string,
      });
      const env = createTestEnv();

      const response = await mcpHandler.fetch(request, env, ctx);
      await (ctx.waitUntil as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];

      expect(response.status).toBe(401);
      expect(env.OAUTH_PROVIDER.revokeGrant).not.toHaveBeenCalled();
    });

    it("should reject tokens with no valid access", async () => {
      const request = createMcpRequest("tools/list");
      const ctx = createMcpContext({ grantedAccess: [] });

      const response = await mcpHandler.fetch(request, createTestEnv(), ctx);

      expect(response.status).toBe(400);
      expect(await response.text()).toContain("No valid access");
    });

    it("serves grants stored before the rename from skills to access", async () => {
      const request = createMcpRequest("tools/list");
      const ctx = createMcpContext({
        grantedAccess: undefined,
        grantedSkills: ["inspect"],
      });

      const response = await mcpHandler.fetch(request, createTestEnv(), ctx);

      expect(response.status).toBe(200);
      const body = await parseSSEResponse<{
        result?: { tools: Array<{ name: string }> };
      }>(response);
      const toolNames = body.result?.tools.map((tool) => tool.name) ?? [];

      expect(toolNames).toContain("search_traces");
      expect(toolNames).not.toContain("update_issue");
    });

    it("accepts legacy preprod grants as inspect", async () => {
      const request = createMcpRequest("tools/list");
      const ctx = createMcpContext({ grantedAccess: ["preprod"] });

      const response = await mcpHandler.fetch(request, createTestEnv(), ctx);

      expect(response.status).toBe(200);
      const body = await parseSSEResponse<{
        result?: { tools: Array<{ name: string }> };
      }>(response);
      const toolNames = body.result?.tools.map((tool) => tool.name) ?? [];

      expect(toolNames).toContain("search_traces");
      expect(toolNames).toContain("search_docs");
      expect(toolNames).not.toContain("update_issue");
    });

    it("attributes OAuth requests to the MCP grant and its upstream kind", async () => {
      const request = createMcpRequest("tools/list");
      const ctx = createMcpContext({ accessToken: "sntrya_test-token" });

      const response = await mcpHandler.fetch(request, createTestEnv(), ctx);

      expect(response.status).toBe(200);
      expect(sentrySetAttributes).toHaveBeenCalledWith(
        expect.objectContaining({
          [ACCESS_METHOD_ATTRIBUTE]: "mcp_grant",
          [UPSTREAM_KIND_ATTRIBUTE]: "user_app",
        }),
      );
    });

    it("applies the authenticated MCP rate limit per user", async () => {
      const mockUserRateLimiter = {
        limit: vi.fn().mockResolvedValue({ success: true }),
      } as unknown as RateLimit;
      const request = createMcpRequest("tools/list");
      const ctx = createMcpContext();
      const env = createTestEnv();
      env.MCP_USER_RATE_LIMITER = mockUserRateLimiter;

      const response = await mcpHandler.fetch(request, env, ctx);

      expect(response.status).toBe(200);
      expect(mockUserRateLimiter.limit).toHaveBeenCalledWith({
        key: expect.stringMatching(/^mcp:user:[0-9a-f]{16}$/),
      });
    });

    it("returns 429 when the authenticated user exceeds the MCP rate limit", async () => {
      const request = createMcpRequest("tools/list");
      const ctx = createMcpContext();
      const env = createTestEnv();
      env.MCP_USER_RATE_LIMITER = {
        limit: vi.fn().mockResolvedValue({ success: false }),
      };

      const response = await mcpHandler.fetch(request, env, ctx);

      expect(response.status).toBe(429);
      expect(await response.text()).toContain("Rate limit exceeded");
    });

    it("accepts Sentry-Bearer direct tokens without OAuth props or refresh tokens", async () => {
      const request = createMcpRequest("tools/list");
      const ctx = {
        waitUntil: vi.fn(),
        passThroughOnException: vi.fn(),
      } as unknown as ExecutionContext;

      const response = await handleSentryBearerMcpRequest(
        request,
        createTestEnv(),
        ctx,
        "sntryu_test-token",
      );

      expect(response.status).toBe(200);
      const body = await parseSSEResponse<{
        result?: { tools: Array<{ name: string }> };
      }>(response);
      const toolNames = body.result?.tools.map((tool) => tool.name) ?? [];

      expect(toolNames).toContain("search_traces");
      expect(toolNames).toContain("update_issue");
      expect(sentrySetAttributes).toHaveBeenCalledWith(
        expect.objectContaining({
          [ACCESS_METHOD_ATTRIBUTE]: "sentry_access",
          [UPSTREAM_KIND_ATTRIBUTE]: "user",
        }),
      );
    });

    it("passes direct tokens and sanitized UTM source to upstream Sentry API calls", async () => {
      const request = createMcpRequest(
        "tools/call",
        {
          name: "whoami",
          arguments: {},
        },
        { headers: { "X-Sentry-Utm-Source": "plugin" } },
      );
      const ctx = {
        waitUntil: vi.fn(),
        passThroughOnException: vi.fn(),
      } as unknown as ExecutionContext;
      const env = createTestEnv();
      env.SENTRY_HOST = "direct-token.test";

      const response = await handleSentryBearerMcpRequest(
        request,
        env,
        ctx,
        DIRECT_AUTH_ASSERTION_TOKEN,
      );

      expect(response.status).toBe(200);
      const structuredContent = {
        user: {
          id: "123456",
          name: "Test User",
          email: "test@example.com",
        },
        sessionConstraints: null,
      };
      const body = await parseSSEResponse<{
        jsonrpc: "2.0";
        id: number;
        result: {
          content: Array<{ type: "text"; text: string }>;
          structuredContent: typeof structuredContent;
        };
      }>(response);

      expect(body).toEqual({
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify(structuredContent),
            },
          ],
          structuredContent,
        },
      });
    });

    it("applies the Sentry-Bearer MCP rate limit per token", async () => {
      const mockTokenRateLimiter = {
        limit: vi.fn().mockResolvedValue({ success: true }),
      } as unknown as RateLimit;
      const request = createMcpRequest("tools/list");
      const ctx = {
        waitUntil: vi.fn(),
        passThroughOnException: vi.fn(),
      } as unknown as ExecutionContext;
      const env = createTestEnv();
      env.MCP_USER_RATE_LIMITER = mockTokenRateLimiter;

      const response = await handleSentryBearerMcpRequest(
        request,
        env,
        ctx,
        "sntryu_test-token",
      );

      expect(response.status).toBe(200);
      expect(mockTokenRateLimiter.limit).toHaveBeenCalledWith({
        key: expect.stringMatching(/^mcp:sentry-token:[0-9a-f]{16}$/),
      });
    });

    it("returns 429 with Sentry-Bearer scope when a direct token exceeds the MCP rate limit", async () => {
      const request = createMcpRequest("tools/list");
      const ctx = {
        waitUntil: vi.fn(),
        passThroughOnException: vi.fn(),
      } as unknown as ExecutionContext;
      const env = createTestEnv();
      env.MCP_USER_RATE_LIMITER = {
        limit: vi.fn().mockResolvedValue({ success: false }),
      };

      const response = await handleSentryBearerMcpRequest(
        request,
        env,
        ctx,
        "sntryu_test-token",
      );

      expect(response.status).toBe(429);
      expect(await response.text()).toContain("Rate limit exceeded");
      expect(response.headers.get("x-sentry-rate-limit-scope")).toBe(
        "sentry_access",
      );
    });

    it("narrows Sentry-Bearer tools with direct access query params", async () => {
      const request = createMcpRequest(
        "tools/list",
        {},
        { path: "/mcp?access=inspect" },
      );
      const ctx = {
        waitUntil: vi.fn(),
        passThroughOnException: vi.fn(),
      } as unknown as ExecutionContext;

      const response = await handleSentryBearerMcpRequest(
        request,
        createTestEnv(),
        ctx,
        "sntryu_test-token",
      );

      expect(response.status).toBe(200);
      const body = await parseSSEResponse<{
        result?: { tools: Array<{ name: string }> };
      }>(response);
      const toolNames = body.result?.tools.map((tool) => tool.name) ?? [];

      expect(toolNames).toContain("search_traces");
      expect(toolNames).not.toContain("update_issue");
    });

    it("removes Sentry-Bearer tools with direct disable-access query params", async () => {
      const request = createMcpRequest(
        "tools/list",
        {},
        { path: "/mcp?disable-access=triage" },
      );
      const ctx = {
        waitUntil: vi.fn(),
        passThroughOnException: vi.fn(),
      } as unknown as ExecutionContext;

      const response = await handleSentryBearerMcpRequest(
        request,
        createTestEnv(),
        ctx,
        "sntryu_test-token",
      );

      expect(response.status).toBe(200);
      const body = await parseSSEResponse<{
        result?: { tools: Array<{ name: string }> };
      }>(response);
      const toolNames = body.result?.tools.map((tool) => tool.name) ?? [];

      expect(toolNames).toContain("search_traces");
      expect(toolNames).not.toContain("update_issue");
    });

    it.each([
      ["skills=inspect", "search_traces", "update_issue"],
      ["disable-skills=triage", "search_traces", "update_issue"],
    ])(
      "still accepts the pre-rename Sentry-Bearer query param %s",
      async (query, listed, unlisted) => {
        const request = createMcpRequest(
          "tools/list",
          {},
          { path: `/mcp?${query}` },
        );
        const ctx = {
          waitUntil: vi.fn(),
          passThroughOnException: vi.fn(),
        } as unknown as ExecutionContext;

        const response = await handleSentryBearerMcpRequest(
          request,
          createTestEnv(),
          ctx,
          "sntryu_test-token",
        );

        expect(response.status).toBe(200);
        const body = await parseSSEResponse<{
          result?: { tools: Array<{ name: string }> };
        }>(response);
        const toolNames = body.result?.tools.map((tool) => tool.name) ?? [];

        expect(toolNames).toContain(listed);
        expect(toolNames).not.toContain(unlisted);
      },
    );

    it("rejects invalid Sentry-Bearer access query params", async () => {
      const request = createMcpRequest(
        "tools/list",
        {},
        { path: "/mcp?access=bogus" },
      );
      const ctx = {
        waitUntil: vi.fn(),
        passThroughOnException: vi.fn(),
      } as unknown as ExecutionContext;

      const response = await handleSentryBearerMcpRequest(
        request,
        createTestEnv(),
        ctx,
        "sntryu_test-token",
      );

      expect(response.status).toBe(400);
      expect(await response.text()).toContain("invalid access");
    });

    it("rejects empty Sentry-Bearer access query params", async () => {
      const request = createMcpRequest(
        "tools/list",
        {},
        { path: "/mcp?access=" },
      );
      const ctx = {
        waitUntil: vi.fn(),
        passThroughOnException: vi.fn(),
      } as unknown as ExecutionContext;

      const response = await handleSentryBearerMcpRequest(
        request,
        createTestEnv(),
        ctx,
        "sntryu_test-token",
      );

      expect(response.status).toBe(400);
      expect(await response.text()).toContain(
        "access must include at least one valid access",
      );
    });
  });

  describe("URL constraints", () => {
    it("rejects upstream permission failures with cached unknown capabilities", async () => {
      const env = createTestEnv();
      const timeoutKey =
        "timeout:caps:v1:test-user-123:sentry.io:test-org:project:test-project";
      env.MCP_CACHE = {
        get: vi.fn().mockImplementation(async (key: string) =>
          key === timeoutKey
            ? {
                regionUrl: "https://us.sentry.io",
                projectCapabilities: null,
                cachedAt: Date.now(),
              }
            : null,
        ),
        put: vi.fn(),
      } as Partial<KVNamespace> as KVNamespace;
      const ctx = createMcpContext({
        accessToken: "test-current-user-token",
        grantedAccess: ["inspect"],
        constraintOrganizationSlug: "test-org",
        constraintProjectSlug: "test-project",
      });
      const profileId = "00000000000040008000000000000001";
      const profileUrl = `https://us.sentry.io/api/0/projects/test-org/test-project/profiling/profiles/${profileId}/`;
      const request = createMcpRequest(
        "tools/call",
        {
          name: "get_profile_details",
          arguments: { profileId },
        },
        { path: "/mcp/test-org/test-project" },
      );
      const originalFetch = globalThis.fetch;
      const apiFetch = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation((input, init) => {
          const url = input instanceof Request ? input.url : String(input);
          if (url === profileUrl) {
            return Promise.resolve(
              Response.json(
                {
                  detail: "You do not have permission to perform this action.",
                },
                { status: 403 },
              ),
            );
          }
          return originalFetch(input, init);
        });

      try {
        const response = await mcpHandler.fetch(request, env, ctx);

        expect(response.status).toBe(200);
        const body = await parseSSEResponse<{
          result: {
            isError?: boolean;
            content: Array<{ type: string; text: string }>;
          };
        }>(response);
        expect(body.result.isError).toBe(true);
        expect(body.result.content).toEqual([
          { type: "text", text: expect.stringContaining("HTTP 403") },
        ]);
        expect(env.MCP_CACHE.put).not.toHaveBeenCalled();
        expect(apiFetch).toHaveBeenCalledOnce();
        const [url, init] = apiFetch.mock.calls[0] ?? [];
        expect(url).toBe(profileUrl);
        expect(new Headers(init?.headers).get("Authorization")).toBe(
          `Bearer ${ctx.props.accessToken}`,
        );
      } finally {
        apiFetch.mockRestore();
      }
    });

    it("keeps the constraint cache write alive after returning the response", async () => {
      let finishWrite!: () => void;
      const writeReady = new Promise<void>((resolve) => {
        finishWrite = resolve;
      });
      let stored: unknown = null;
      const env = createTestEnv();
      env.MCP_CACHE = {
        get: vi.fn().mockResolvedValue(null),
        put: vi.fn().mockImplementation(async (_key: string, value: string) => {
          await writeReady;
          stored = JSON.parse(value);
        }),
      } as Partial<KVNamespace> as KVNamespace;
      const ctx = Object.assign(createExecutionContext(), {
        props: { ...DEFAULT_OAUTH_PROPS },
      });
      const request = createMcpRequest(
        "initialize",
        {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
        { path: "/mcp/sentry-mcp-evals/cloudflare-mcp" },
      );

      try {
        const response = await mcpHandler.fetch(request, env, ctx);
        expect(response.status).toBe(200);
        const body = await parseSSEResponse<{
          result: { protocolVersion: string };
        }>(response);
        expect(body.result.protocolVersion).toBeDefined();
        expect(stored).toBeNull();

        let backgroundCompleted = false;
        const background = waitOnExecutionContext(ctx).then(() => {
          backgroundCompleted = true;
        });
        // Let completed tasks drain; only the blocked KV write should remain.
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(backgroundCompleted).toBe(false);

        finishWrite();
        await background;
        expect(stored).not.toBeNull();
      } finally {
        finishWrite();
        await waitOnExecutionContext(ctx);
      }
    });

    it("should handle /mcp without constraints", async () => {
      const request = createMcpRequest(
        "initialize",
        {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
        { path: "/mcp" },
      );
      const ctx = createMcpContext();

      const response = await mcpHandler.fetch(request, createTestEnv(), ctx);

      expect(response.status).toBe(200);
      const body = await parseSSEResponse<{
        result?: { protocolVersion: string };
      }>(response);
      expect(body.result?.protocolVersion).toBeDefined();
    });

    it("should return 404 for invalid URL pattern", async () => {
      const request = new Request("http://localhost/invalid-path", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }),
      });
      const ctx = createMcpContext();

      const response = await mcpHandler.fetch(request, createTestEnv(), ctx);

      expect(response.status).toBe(404);
    });

    it("should handle /mcp/:org with valid organization", async () => {
      const request = createMcpRequest(
        "initialize",
        {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
        { path: "/mcp/sentry-mcp-evals" },
      );
      const ctx = createMcpContext();

      const response = await mcpHandler.fetch(request, createTestEnv(), ctx);

      expect(response.status).toBe(200);
      const body = await parseSSEResponse<{
        result?: { protocolVersion: string };
      }>(response);
      expect(body.result?.protocolVersion).toBeDefined();
    });

    it("should return 404 for non-existent organization", async () => {
      const request = createMcpRequest(
        "initialize",
        {},
        { path: "/mcp/nonexistent-org" },
      );
      const ctx = createMcpContext();

      const response = await mcpHandler.fetch(request, createTestEnv(), ctx);

      expect(response.status).toBe(404);
      expect(await response.text()).toContain("not found");
    });

    it("does not pre-verify Sentry-Bearer URL constraints", async () => {
      const request = createMcpRequest(
        "initialize",
        {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
        { path: "/mcp/nonexistent-org" },
      );
      const ctx = {
        waitUntil: vi.fn(),
        passThroughOnException: vi.fn(),
      } as unknown as ExecutionContext;

      const response = await handleSentryBearerMcpRequest(
        request,
        createTestEnv(),
        ctx,
        "sntryu_test-token",
      );

      expect(response.status).toBe(200);
      const body = await parseSSEResponse<{
        result?: { protocolVersion: string };
      }>(response);
      expect(body.result?.protocolVersion).toBeDefined();
    });

    it("returns 401 invalid_token when the token is org-scoped but the MCP URL uses a different organization", async () => {
      const request = createMcpRequest(
        "initialize",
        {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
        { path: "/mcp/other-org" },
      );
      const ctx = createMcpContext({
        constraintOrganizationSlug: "my-org",
      });

      const response = await mcpHandler.fetch(request, createTestEnv(), ctx);

      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toMatch(
        /^Bearer error="invalid_token"/,
      );
      expect(await response.text()).toContain("scoped to an organization");
    });

    it("returns 401 invalid_token when the token is project-scoped but the MCP URL uses a different project", async () => {
      const request = createMcpRequest(
        "initialize",
        {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
        { path: "/mcp/my-org/wrong-project" },
      );
      const ctx = createMcpContext({
        constraintOrganizationSlug: "my-org",
        constraintProjectSlug: "expected-project",
      });

      const response = await mcpHandler.fetch(request, createTestEnv(), ctx);

      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toMatch(
        /^Bearer error="invalid_token"/,
      );
      expect(await response.text()).toContain("scoped to a project");
    });

    it("returns 401 invalid_token when the token is project-scoped but the MCP URL omits the project segment", async () => {
      const request = createMcpRequest(
        "initialize",
        {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
        { path: "/mcp/my-org" },
      );
      const ctx = createMcpContext({
        constraintOrganizationSlug: "my-org",
        constraintProjectSlug: "my-project",
      });

      const response = await mcpHandler.fetch(request, createTestEnv(), ctx);

      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toMatch(
        /^Bearer error="invalid_token"/,
      );
      expect(await response.text()).toContain("scoped to a project");
    });
  });

  describe("MCP protocol", () => {
    it("should respond to tools/list with available tools", async () => {
      const request = createMcpRequest("tools/list");
      const ctx = createMcpContext();

      const response = await mcpHandler.fetch(request, createTestEnv(), ctx);

      expect(response.status).toBe(200);
      const body = await parseSSEResponse<{
        result?: { tools: Array<{ name: string }> };
      }>(response);
      expect(body.result?.tools).toBeDefined();
      expect(Array.isArray(body.result?.tools)).toBe(true);
      expect(body.result?.tools.length).toBeGreaterThan(0);
    });

    it("should filter tools based on granted access", async () => {
      const request = createMcpRequest("tools/list");
      const ctx = createMcpContext({ grantedAccess: ["docs"] });

      const response = await mcpHandler.fetch(request, createTestEnv(), ctx);

      expect(response.status).toBe(200);
      const body = await parseSSEResponse<{
        result?: { tools: Array<{ name: string }> };
      }>(response);
      const toolNames = body.result?.tools.map((tool) => tool.name) ?? [];

      expect(toolNames).toContain("search_docs");
      expect(toolNames).toContain("get_doc");
      expect(toolNames).not.toContain("get_issue_details");
      expect(toolNames).not.toContain("search_sentry_tools");
    });

    it("rejects a browser Origin from another host", async () => {
      const request = createMcpRequest(
        "tools/list",
        {},
        {
          headers: { Origin: "https://attacker.example" },
        },
      );

      const response = await mcpHandler.fetch(
        request,
        createTestEnv(),
        createMcpContext(),
      );

      expect(response.status).toBe(403);
    });

    it("accepts a browser Origin from the serving host", async () => {
      const request = createMcpRequest(
        "tools/list",
        {},
        {
          headers: { Origin: "http://localhost" },
        },
      );

      const response = await mcpHandler.fetch(
        request,
        createTestEnv(),
        createMcpContext(),
      );

      expect(response.status).toBe(200);
    });

    it("answers GET with 405 because the server keeps no event stream", async () => {
      const request = new Request("http://localhost/mcp", {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          "CF-Connecting-IP": "192.0.2.1",
          Host: "localhost",
        },
      });

      const response = await mcpHandler.fetch(
        request,
        createTestEnv(),
        createMcpContext(),
      );

      expect(response.status).toBe(405);
    });
  });

  describe("request limits", () => {
    function createDirectContext(): ExecutionContext {
      return {
        waitUntil: vi.fn(),
        passThroughOnException: vi.fn(),
      } as unknown as ExecutionContext;
    }

    function callPaddedTool(padding: string): Request {
      return createMcpRequest("tools/call", {
        name: "get_sentry_mcp_info",
        arguments: {},
        _meta: { padding },
      });
    }

    it("accepts a tool call whose body is just under the size limit", async () => {
      const emptyBodyBytes = (await callPaddedTool("").text()).length;
      const request = callPaddedTool(
        "a".repeat(MAX_MCP_REQUEST_BODY_BYTES - emptyBodyBytes),
      );

      const response = await handleSentryBearerMcpRequest(
        request,
        createTestEnv(),
        createDirectContext(),
        "sntryu_test-token",
      );

      expect(response.status).toBe(200);
      const body = await parseSSEResponse<{
        result?: { isError?: boolean };
      }>(response);
      expect(body.result).toBeDefined();
      expect(body.result?.isError).toBeFalsy();
    });

    it("rejects a body over the size limit with a declared Content-Length", async () => {
      const request = callPaddedTool("a".repeat(MAX_MCP_REQUEST_BODY_BYTES));

      const response = await handleSentryBearerMcpRequest(
        request,
        createTestEnv(),
        createDirectContext(),
        "sntryu_test-token",
      );

      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: `Payload Too Large: Request body must not exceed ${MAX_MCP_REQUEST_BODY_BYTES} bytes`,
        },
        id: null,
      });
    });

    it("rejects a streamed body over the size limit without Content-Length", async () => {
      const chunk = new TextEncoder().encode("a".repeat(64 * 1024));
      let sent = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent > MAX_MCP_REQUEST_BODY_BYTES) {
            controller.close();
            return;
          }
          sent += chunk.byteLength;
          controller.enqueue(chunk);
        },
      });
      const request = new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Host: "localhost",
        },
        body: stream,
      });
      expect(request.headers.get("content-length")).toBeNull();

      const response = await handleSentryBearerMcpRequest(
        request,
        createTestEnv(),
        createDirectContext(),
        "sntryu_test-token",
      );

      expect(response.status).toBe(413);
    });

    it("rejects tool arguments over the element limit before running the tool", async () => {
      const request = createMcpRequest("tools/call", {
        name: "search_errors",
        arguments: {
          organizationSlug: "sentry-mcp-evals",
          query: "errors",
          fields: Array.from({ length: MAX_TOOL_INPUT_ELEMENTS }, () => "id"),
        },
      });

      const response = await handleSentryBearerMcpRequest(
        request,
        createTestEnv(),
        createDirectContext(),
        "sntryu_test-token",
      );

      expect(response.status).toBe(200);
      const body = await parseSSEResponse<{
        result?: { isError?: boolean; content?: Array<{ text?: string }> };
      }>(response);
      expect(body.result?.isError).toBe(true);
      expect(body.result?.content?.[0]?.text).toBe(
        `Invalid arguments for tool search_errors: arguments contain more than the maximum of ${MAX_TOOL_INPUT_ELEMENTS} elements`,
      );
    });
  });
});
