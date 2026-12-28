import { createExecutionContext, env } from "cloudflare:test";
import { getOAuthApi } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { SCOPES } from "../../constants";
import { PKCE_CODE_CHALLENGE, PKCE_CODE_VERIFIER } from "../../test-utils/pkce";
import app from "../app";
import handler from "../index";
import mcpHandler from "../lib/mcp-handler";
import type { Env } from "../types";
import oauthRoute from "./index";
import { type OAuthState, signState } from "./state";

const { exchangeCodeForAccessToken, logError, logIssue, logWarn } = vi.hoisted(
  () => ({
    exchangeCodeForAccessToken: vi.fn(),
    logError: vi.fn(),
    logIssue: vi.fn(),
    logWarn: vi.fn(),
  }),
);

vi.mock("@sentry/mcp-core/telem/logging", () => ({
  logError,
  logWarn,
  logIssue,
}));

vi.mock("./helpers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./helpers")>();

  return {
    ...actual,
    exchangeCodeForAccessToken,
  };
});

const REDIRECT_URI = "https://example.com/callback";
const CLIENT_STATE = "client-original-state";
const COOKIE_SECRET = "test-cookie-secret-key-for-hmac";

function createTestApp() {
  const hono = new Hono<{ Bindings: Env }>();
  hono.route("/oauth", oauthRoute);
  return hono;
}

function createOAuthApi(testEnv: Env) {
  return getOAuthApi(
    {
      apiRoute: "/mcp",
      apiHandler: mcpHandler,
      defaultHandler: app,
      authorizeEndpoint: "/oauth/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      resourceMetadata: {
        resource: "http://localhost/mcp",
        authorization_servers: ["http://localhost"],
      },
      scopesSupported: Object.keys(SCOPES),
    },
    testEnv,
  );
}

function createTestEnv(): Env {
  const baseEnv = {
    ...(env as Record<string, unknown>),
    CF_VERSION_METADATA: {
      id: "test-version-id",
    },
    COOKIE_SECRET,
    SENTRY_CLIENT_ID: "test-client-id",
    SENTRY_CLIENT_SECRET: "test-client-secret",
    SENTRY_HOST: "sentry.io",
  } as Env;

  return {
    ...baseEnv,
    OAUTH_PROVIDER: createOAuthApi(baseEnv),
  };
}

async function createClient(testEnv: Env, name = "Test Client") {
  return await testEnv.OAUTH_PROVIDER.createClient({
    clientName: name,
    redirectUris: [REDIRECT_URI],
    tokenEndpointAuthMethod: "none",
  });
}

async function createSignedCallbackState(
  clientId: string,
  resource?: string,
  access: string[] = ["inspect"],
  overrides: { req?: Record<string, unknown>; exp?: number } = {},
): Promise<string> {
  const now = Date.now();
  const payload: OAuthState = {
    req: {
      clientId,
      redirectUri: REDIRECT_URI,
      responseType: "code",
      scope: ["org:read"],
      access,
      codeChallenge: PKCE_CODE_CHALLENGE,
      codeChallengeMethod: "S256",
      ...(resource ? { resource } : {}),
      ...overrides.req,
    },
    iat: now,
    exp: overrides.exp ?? now + 10 * 60 * 1000,
  };

  return await signState(payload, COOKIE_SECRET);
}

async function approveClient(
  oauthApp: ReturnType<typeof createTestApp>,
  testEnv: Env,
  clientId: string,
  resource?: string,
) {
  const approvalState = await signState(
    {
      req: {
        oauthReqInfo: {
          clientId,
          redirectUri: REDIRECT_URI,
          responseType: "code",
          scope: ["org:read"],
          ...(resource ? { resource } : {}),
        },
      },
      iat: Date.now(),
      exp: Date.now() + 10 * 60 * 1000,
    },
    COOKIE_SECRET,
  );
  const formData = new FormData();
  formData.append("state", approvalState);
  formData.append("access", "inspect");

  const response = await oauthApp.fetch(
    new Request("http://localhost/oauth/authorize", {
      method: "POST",
      body: formData,
    }),
    testEnv,
  );

  expect(response.status).toBe(302);

  const cookie = response.headers.get("Set-Cookie")?.split(";")[0];
  assert(cookie, "approval response should set the approval cookie");
  return cookie;
}

async function callCallback(
  oauthApp: ReturnType<typeof createTestApp>,
  testEnv: Env,
  options: {
    state: string;
    cookie?: string;
    code?: string;
    error?: string;
    errorDescription?: string;
  },
) {
  const url = new URL("http://localhost/oauth/callback");
  url.searchParams.set("state", options.state);
  if (options.code) {
    url.searchParams.set("code", options.code);
  }
  if (options.error) {
    url.searchParams.set("error", options.error);
  }
  if (options.errorDescription) {
    url.searchParams.set("error_description", options.errorDescription);
  }

  return await oauthApp.fetch(
    new Request(url, {
      method: "GET",
      ...(options.cookie ? { headers: { Cookie: options.cookie } } : {}),
    }),
    testEnv,
  );
}

function createTokenExchangeRequest(clientId: string, code: string) {
  return new Request("http://localhost/oauth/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: PKCE_CODE_VERIFIER,
    }).toString(),
  });
}

function createMcpInitializeRequest(accessToken: string, path = "/mcp") {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "CF-Connecting-IP": "192.0.2.1",
      Host: "localhost",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "callback-test-client", version: "1.0.0" },
      },
    }),
  });
}

async function parseSseJson<T>(response: Response): Promise<T> {
  const text = await response.text();
  const dataLine = text.split("\n").find((line) => line.startsWith("data: "));

  if (!dataLine) {
    throw new Error(`No SSE payload found in response: ${text}`);
  }

  return JSON.parse(dataLine.slice(6)) as T;
}

describe("oauth callback routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    logError.mockReturnValue(undefined);
    logIssue.mockReturnValue(undefined);
    logWarn.mockReturnValue(undefined);
    exchangeCodeForAccessToken.mockResolvedValue([
      {
        access_token: "sentry-access-token",
        refresh_token: "sentry-refresh-token",
        expires_in: 3600,
        user: {
          id: "user-123",
          name: "Test User",
        },
      },
      null,
    ]);
  });

  describe("GET /oauth/callback", () => {
    it("rejects callback with invalid state param", async () => {
      const oauthApp = createTestApp();
      const response = await oauthApp.fetch(
        new Request(
          "http://localhost/oauth/callback?code=test-code&state=%%%INVALID%%%",
        ),
        createTestEnv(),
      );

      expect(response.status).toBe(400);
      expect(await response.text()).toBe("Invalid state");
    });

    it("accepts an ephemeral loopback port against a portless CIMD registration", async () => {
      const loopbackRedirectUri = "http://localhost:3118/callback";
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await testEnv.OAUTH_PROVIDER.createClient({
        clientName: "Claude Code",
        redirectUris: [
          "http://localhost/callback",
          "http://127.0.0.1/callback",
        ],
        tokenEndpointAuthMethod: "none",
      });

      const approvalState = await signState(
        {
          req: {
            oauthReqInfo: {
              clientId: client.clientId,
              redirectUri: loopbackRedirectUri,
              responseType: "code",
              scope: ["org:read"],
            },
          },
          iat: Date.now(),
          exp: Date.now() + 10 * 60 * 1000,
        },
        COOKIE_SECRET,
      );
      const formData = new FormData();
      formData.append("state", approvalState);
      formData.append("access", "inspect");
      const approval = await oauthApp.fetch(
        new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        }),
        testEnv,
      );
      expect(approval.status).toBe(302);
      const cookie = approval.headers.get("Set-Cookie")?.split(";")[0];
      assert(cookie, "approval response should set the approval cookie");

      const now = Date.now();
      const state = await signState(
        {
          req: {
            clientId: client.clientId,
            redirectUri: loopbackRedirectUri,
            responseType: "code",
            scope: ["org:read"],
            access: ["inspect"],
            codeChallenge: PKCE_CODE_CHALLENGE,
            codeChallengeMethod: "S256",
          },
          iat: now,
          exp: now + 10 * 60 * 1000,
        },
        COOKIE_SECRET,
      );

      const response = await callCallback(oauthApp, testEnv, {
        state,
        cookie,
        code: "test-code",
      });

      expect(response.status).toBe(302);
    });

    it("relays upstream access_denied to the client with its original state and iss", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const cookie = await approveClient(oauthApp, testEnv, client.clientId);
      const state = await createSignedCallbackState(
        client.clientId,
        undefined,
        undefined,
        { req: { state: CLIENT_STATE } },
      );

      const response = await callCallback(oauthApp, testEnv, {
        state,
        cookie,
        error: "access_denied",
        errorDescription: "<script>upstream text</script>",
      });

      expect(response.status).toBe(302);
      const location = new URL(response.headers.get("location")!);
      expect(`${location.origin}${location.pathname}`).toBe(REDIRECT_URI);
      expect(Object.fromEntries(location.searchParams)).toEqual({
        error: "access_denied",
        error_description: "The user denied the authorization request",
        state: CLIENT_STATE,
        iss: "http://localhost",
      });
      expect(logWarn).toHaveBeenCalledWith(
        "[oauth] Upstream authorization callback error",
        expect.objectContaining({
          loggerScope: ["cloudflare", "oauth", "callback"],
        }),
      );
      expect(logIssue).not.toHaveBeenCalled();
      expect(exchangeCodeForAccessToken).not.toHaveBeenCalled();
    });

    it.each([
      ["temporarily_unavailable", "temporarily_unavailable", true],
      ["server_error", "server_error", true],
      ["invalid_request", "server_error", false],
      ["invalid_scope", "server_error", true],
      ["provider_broke_it", "server_error", true],
    ])(
      "relays upstream %s to the client as %s",
      async (upstreamError, clientError, shouldLogIssue) => {
        const testEnv = createTestEnv();
        const oauthApp = createTestApp();
        const client = await createClient(testEnv);
        const cookie = await approveClient(oauthApp, testEnv, client.clientId);
        const state = await createSignedCallbackState(
          client.clientId,
          undefined,
          undefined,
          { req: { state: CLIENT_STATE } },
        );

        const response = await callCallback(oauthApp, testEnv, {
          state,
          cookie,
          error: upstreamError,
          errorDescription: "upstream text",
        });

        expect(response.status).toBe(302);
        const location = new URL(response.headers.get("location")!);
        expect(location.searchParams.get("error")).toBe(clientError);
        expect(location.searchParams.get("error_description")).not.toContain(
          "upstream text",
        );
        expect(location.searchParams.get("state")).toBe(CLIENT_STATE);
        expect(location.searchParams.get("iss")).toBe("http://localhost");
        expect(shouldLogIssue ? logIssue : logWarn).toHaveBeenCalledWith(
          "[oauth] Upstream authorization callback error",
          expect.objectContaining({
            loggerScope: ["cloudflare", "oauth", "callback"],
          }),
        );
        expect(shouldLogIssue ? logWarn : logIssue).not.toHaveBeenCalled();
        expect(exchangeCodeForAccessToken).not.toHaveBeenCalled();
      },
    );

    it("omits state from the error redirect when the client sent none", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const cookie = await approveClient(oauthApp, testEnv, client.clientId);
      const state = await createSignedCallbackState(client.clientId);

      const response = await callCallback(oauthApp, testEnv, {
        state,
        cookie,
        error: "access_denied",
      });

      expect(response.status).toBe(302);
      const location = new URL(response.headers.get("location")!);
      expect(location.searchParams.get("error")).toBe("access_denied");
      expect(location.searchParams.has("state")).toBe(false);
    });

    it("does not redirect an upstream error when the state is expired", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const cookie = await approveClient(oauthApp, testEnv, client.clientId);
      const state = await createSignedCallbackState(
        client.clientId,
        undefined,
        undefined,
        { req: { state: CLIENT_STATE }, exp: Date.now() - 1000 },
      );

      const response = await callCallback(oauthApp, testEnv, {
        state,
        cookie,
        error: "access_denied",
      });

      expect(response.status).toBe(400);
      expect(response.headers.get("location")).toBeNull();
      expect(await response.text()).toBe("Invalid state");
    });

    it("does not redirect an upstream error when the state signature is tampered", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const cookie = await approveClient(oauthApp, testEnv, client.clientId);
      const signedState = await createSignedCallbackState(
        client.clientId,
        undefined,
        undefined,
        { req: { state: CLIENT_STATE } },
      );
      const [signature, payload] = signedState.split(".");
      assert(
        signature && payload,
        "signed state should be <signature>.<payload>",
      );
      const tamperedDigit = signature.endsWith("a") ? "b" : "a";
      const tamperedState = `${signature.slice(0, -1)}${tamperedDigit}.${payload}`;

      const response = await callCallback(oauthApp, testEnv, {
        state: tamperedState,
        cookie,
        error: "access_denied",
      });

      expect(response.status).toBe(400);
      expect(response.headers.get("location")).toBeNull();
      expect(await response.text()).toBe("Invalid state");
    });

    it("does not redirect an upstream error without an approved client cookie", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const state = await createSignedCallbackState(
        client.clientId,
        undefined,
        undefined,
        { req: { state: CLIENT_STATE } },
      );

      const response = await callCallback(oauthApp, testEnv, {
        state,
        error: "access_denied",
      });

      expect(response.status).toBe(403);
      expect(response.headers.get("location")).toBeNull();
      expect(await response.text()).toBe(
        "Authorization failed: Client not approved",
      );
    });

    it("never redirects an upstream error to an unregistered redirect URI", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const cookie = await approveClient(oauthApp, testEnv, client.clientId);
      const state = await createSignedCallbackState(
        client.clientId,
        undefined,
        undefined,
        {
          req: {
            redirectUri: "https://attacker.example/callback",
            state: CLIENT_STATE,
          },
        },
      );

      const response = await callCallback(oauthApp, testEnv, {
        state,
        cookie,
        error: "access_denied",
      });

      expect(response.status).toBe(400);
      expect(response.headers.get("location")).toBeNull();
      expect(await response.text()).toBe(
        "Authorization failed: Invalid redirect URL",
      );
    });

    it("renders a safe error page when the callback is missing a code", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const cookie = await approveClient(oauthApp, testEnv, client.clientId);
      const state = await createSignedCallbackState(client.clientId);

      const response = await callCallback(oauthApp, testEnv, {
        state,
        cookie,
      });

      const body = await response.text();
      expect(response.status).toBe(400);
      expect(body).toContain("did not include an authorization code");
      expect(exchangeCodeForAccessToken).not.toHaveBeenCalled();
    });

    it("rejects callback without approved client cookie", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const state = await createSignedCallbackState(client.clientId);

      const response = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
      });

      expect(response.status).toBe(403);
      expect(await response.text()).toBe(
        "Authorization failed: Client not approved",
      );
    });

    it("rejects callback with invalid client approval cookie", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const state = await createSignedCallbackState(client.clientId);

      const response = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
        cookie: "mcp-approved-clients=invalid-cookie-value",
      });

      expect(response.status).toBe(403);
      expect(await response.text()).toBe(
        "Authorization failed: Client not approved",
      );
    });

    it("rejects callback with legacy preprod access selection", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const cookie = await approveClient(oauthApp, testEnv, client.clientId);
      const state = await createSignedCallbackState(
        client.clientId,
        undefined,
        ["preprod"],
      );

      const response = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
        cookie,
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toContain(
        "You must select at least one valid permission",
      );
    });

    it("rejects callback with cookie for different client", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const approvedClient = await createClient(testEnv, "Approved Client");
      const otherClient = await createClient(testEnv, "Other Client");
      const cookie = await approveClient(
        oauthApp,
        testEnv,
        approvedClient.clientId,
      );
      const state = await createSignedCallbackState(otherClient.clientId);

      const response = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
        cookie,
      });

      expect(response.status).toBe(403);
      expect(await response.text()).toBe(
        "Authorization failed: Client not approved",
      );
    });

    it("rejects callback when state signature is tampered", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const cookie = await approveClient(oauthApp, testEnv, client.clientId);
      const signedState = await createSignedCallbackState(client.clientId);
      const [signature, payload] = signedState.split(".");
      assert(
        signature && payload,
        "signed state should be <signature>.<payload>",
      );
      const tamperedDigit = signature.endsWith("a") ? "b" : "a";
      const tamperedState = `${signature.slice(0, -1)}${tamperedDigit}.${payload}`;

      const response = await callCallback(oauthApp, testEnv, {
        state: tamperedState,
        code: "test-code",
        cookie,
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toBe("Invalid state");
    });

    it.each([
      undefined,
      "http://localhost/mcp",
      "http://localhost/mcp?experimental=1",
      "http://localhost/mcp/test-org",
      "http://localhost/mcp/test-org/test-project",
    ])("accepts callback with resource %s", async (resource) => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const cookie = await approveClient(
        oauthApp,
        testEnv,
        client.clientId,
        resource,
      );
      const state = await createSignedCallbackState(client.clientId, resource);

      const response = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
        cookie,
      });

      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toContain(REDIRECT_URI);
      expect(response.headers.get("location")).toContain("code=");
      expect(
        new URL(response.headers.get("location")!).searchParams.get("iss"),
      ).toBe("http://localhost");
    });

    it("completes callback, exchanges the code, and uses the resulting token at /mcp", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const cookie = await approveClient(
        oauthApp,
        testEnv,
        client.clientId,
        "http://localhost/mcp",
      );
      const state = await createSignedCallbackState(
        client.clientId,
        "http://localhost/mcp",
      );

      const callbackResponse = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
        cookie,
      });

      expect(callbackResponse.status).toBe(302);

      const redirectUrl = new URL(callbackResponse.headers.get("location")!);
      const authorizationCode = redirectUrl.searchParams.get("code");

      expect(authorizationCode).toBeTruthy();
      expect(redirectUrl.searchParams.get("iss")).toBe("http://localhost");

      const tokenCtx = createExecutionContext();
      const tokenResponse = await handler.fetch(
        createTokenExchangeRequest(client.clientId, authorizationCode!),
        testEnv,
        tokenCtx,
      );

      expect(tokenResponse.status).toBe(200);

      const tokenPayload = await tokenResponse.json<{
        access_token: string;
        token_type: string;
        resource?: string;
      }>();

      expect(tokenPayload.access_token).toBeTruthy();
      expect(tokenPayload.token_type).toBe("bearer");
      expect(tokenPayload.resource).toBe("http://localhost/mcp");

      const mcpCtx = createExecutionContext();
      const mcpResponse = await handler.fetch(
        createMcpInitializeRequest(tokenPayload.access_token),
        testEnv,
        mcpCtx,
      );

      expect(mcpResponse.status).toBe(200);
      const body = await parseSseJson<{
        result?: { protocolVersion: string };
      }>(mcpResponse);
      expect(body.result?.protocolVersion).toBeDefined();
    });

    it("stores the scopes Sentry actually granted alongside access-derived grantedScopes", async () => {
      // Sentry returns the token's real scopes in the token response. With
      // only `inspect` selected, access-derived grantedScopes are read-only,
      // but the upstream token can still carry write scopes.
      exchangeCodeForAccessToken.mockResolvedValueOnce([
        {
          access_token: "sentry-access-token",
          refresh_token: "sentry-refresh-token",
          expires_in: 3600,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          token_type: "bearer",
          user: { id: "user-123", name: "Test User" },
          scope: "team:write org:read event:write  project:write alerts:write",
        },
        null,
      ]);

      const testEnv = createTestEnv();
      const completeAuthorization = vi.spyOn(
        testEnv.OAUTH_PROVIDER,
        "completeAuthorization",
      );
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const cookie = await approveClient(oauthApp, testEnv, client.clientId);
      const state = await createSignedCallbackState(client.clientId);

      const callbackResponse = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
        cookie,
      });

      expect(callbackResponse.status).toBe(302);
      expect(completeAuthorization).toHaveBeenCalledOnce();
      const call = completeAuthorization.mock.calls[0];
      assert(call, "completeAuthorization should have been called");
      const props = call[0].props as Record<string, unknown>;

      expect(props["upstreamScopes"]).toEqual([
        "alerts:write",
        "event:write",
        "org:read",
        "project:write",
        "team:write",
      ]);
      expect(props["grantedAccess"]).toEqual(["inspect"]);
      expect(props["grantedScopes"]).not.toEqual(props["upstreamScopes"]);
    });

    it("omits upstreamScopes when Sentry's token response has no scope", async () => {
      const testEnv = createTestEnv();
      const completeAuthorization = vi.spyOn(
        testEnv.OAUTH_PROVIDER,
        "completeAuthorization",
      );
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const cookie = await approveClient(oauthApp, testEnv, client.clientId);
      const state = await createSignedCallbackState(client.clientId);

      const callbackResponse = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
        cookie,
      });

      expect(callbackResponse.status).toBe(302);
      const call = completeAuthorization.mock.calls[0];
      assert(call, "completeAuthorization should have been called");
      const props = call[0].props as Record<string, unknown>;
      expect(props["upstreamScopes"]).toBeUndefined();
    });

    it("completes callback for a scoped resource, exchanges the code, and uses the token at the same scoped /mcp path", async () => {
      const scopedResource =
        "http://localhost/mcp/sentry-mcp-evals/cloudflare-mcp";
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const cookie = await approveClient(
        oauthApp,
        testEnv,
        client.clientId,
        scopedResource,
      );
      const state = await createSignedCallbackState(
        client.clientId,
        scopedResource,
      );

      const callbackResponse = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
        cookie,
      });

      expect(callbackResponse.status).toBe(302);

      const redirectUrl = new URL(callbackResponse.headers.get("location")!);
      const authorizationCode = redirectUrl.searchParams.get("code");

      expect(authorizationCode).toBeTruthy();
      expect(redirectUrl.searchParams.get("iss")).toBe("http://localhost");

      const tokenCtx = createExecutionContext();
      const tokenResponse = await handler.fetch(
        createTokenExchangeRequest(client.clientId, authorizationCode!),
        testEnv,
        tokenCtx,
      );

      expect(tokenResponse.status).toBe(200);

      const tokenPayload = await tokenResponse.json<{
        access_token: string;
        resource?: string;
      }>();

      // The token is bound to the provider's one resource; the scope of the
      // URL is enforced through the grant props.
      expect(tokenPayload.resource).toBe("http://localhost/mcp");

      const mcpCtx = createExecutionContext();
      const mcpResponse = await handler.fetch(
        createMcpInitializeRequest(
          tokenPayload.access_token,
          "/mcp/sentry-mcp-evals/cloudflare-mcp",
        ),
        testEnv,
        mcpCtx,
      );

      expect(mcpResponse.status).toBe(200);
      const body = await parseSseJson<{
        result?: { protocolVersion: string };
      }>(mcpResponse);
      expect(body.result?.protocolVersion).toBeDefined();
    });

    it.each([
      "http://localhost/",
      "https://attacker.com/mcp",
      "http://localhost/api",
      "http://localhost#",
    ])("rejects callback with invalid resource %s", async (resource) => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const cookie = await approveClient(oauthApp, testEnv, client.clientId);
      const state = await createSignedCallbackState(client.clientId, resource);

      const response = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
        cookie,
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toContain("Invalid resource parameter");
    });
  });
});
