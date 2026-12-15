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
import { type OAuthState, signState, verifyAndParseState } from "./state";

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
  overrides: { req?: Record<string, unknown>; exp?: number } = {},
): Promise<string> {
  const now = Date.now();
  const payload: OAuthState = {
    req: {
      clientId,
      redirectUri: REDIRECT_URI,
      responseType: "code",
      scope: ["org:read"],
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

/** Returns the sealed state embedded in the consent form. */
function extractConsentState(html: string): string {
  const state = html.match(/name="state" value="([^"]+)"/)?.[1];
  assert(state, "consent form should include a sealed state");
  return state;
}

/** Submits the consent screen that the callback rendered. */
async function submitConsent(
  oauthApp: ReturnType<typeof createTestApp>,
  testEnv: Env,
  consentResponse: Response,
  {
    decision = "approve",
    skills = ["inspect"],
  }: { decision?: string; skills?: string[] } = {},
) {
  expect(consentResponse.status).toBe(200);
  const formData = new FormData();
  formData.append("state", extractConsentState(await consentResponse.text()));
  formData.append("decision", decision);
  for (const skill of skills) {
    formData.append("skill", skill);
  }

  return await oauthApp.fetch(
    new Request("http://localhost/oauth/authorize", {
      method: "POST",
      body: formData,
    }),
    testEnv,
  );
}

async function callCallback(
  oauthApp: ReturnType<typeof createTestApp>,
  testEnv: Env,
  options: {
    state: string;
    code?: string;
    cookie?: string;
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
  return new Request("https://mcp.sentry.dev/oauth/token", {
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
        token_type: "bearer",
        expires_in: 3600,
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        user: {
          id: "user-123",
          name: "Test User",
          email: "test@example.com",
        },
        scope: "org:read",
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

      const now = Date.now();
      const state = await signState(
        {
          req: {
            clientId: client.clientId,
            redirectUri: loopbackRedirectUri,
            responseType: "code",
            scope: ["org:read"],
            codeChallenge: PKCE_CODE_CHALLENGE,
            codeChallengeMethod: "S256",
          },
          iat: now,
          exp: now + 10 * 60 * 1000,
        },
        COOKIE_SECRET,
      );

      const consent = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
      });
      const response = await submitConsent(oauthApp, testEnv, consent);

      expect(response.status).toBe(302);
    });

    it("relays upstream access_denied to the client with its original state and iss", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const state = await createSignedCallbackState(
        client.clientId,
        undefined,
        { req: { state: CLIENT_STATE } },
      );

      const response = await callCallback(oauthApp, testEnv, {
        state,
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
        const state = await createSignedCallbackState(
          client.clientId,
          undefined,
          { req: { state: CLIENT_STATE } },
        );

        const response = await callCallback(oauthApp, testEnv, {
          state,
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
      const state = await createSignedCallbackState(client.clientId);

      const response = await callCallback(oauthApp, testEnv, {
        state,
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
      const state = await createSignedCallbackState(
        client.clientId,
        undefined,
        { req: { state: CLIENT_STATE }, exp: Date.now() - 1000 },
      );

      const response = await callCallback(oauthApp, testEnv, {
        state,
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
      const signedState = await createSignedCallbackState(
        client.clientId,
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
        error: "access_denied",
      });

      expect(response.status).toBe(400);
      expect(response.headers.get("location")).toBeNull();
      expect(await response.text()).toBe("Invalid state");
    });

    it("never redirects an upstream error to an unregistered redirect URI", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const state = await createSignedCallbackState(
        client.clientId,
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
      const state = await createSignedCallbackState(client.clientId);

      const response = await callCallback(oauthApp, testEnv, {
        state,
      });

      const body = await response.text();
      expect(response.status).toBe(400);
      expect(body).toContain("did not include an authorization code");
      expect(exchangeCodeForAccessToken).not.toHaveBeenCalled();
    });

    it("rejects an approval with only a legacy preprod skill", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const state = await createSignedCallbackState(client.clientId);

      const consent = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
      });
      const response = await submitConsent(oauthApp, testEnv, consent, {
        skills: ["preprod"],
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toContain(
        "You must select at least one valid permission",
      );
    });

    it("rejects callback when state signature is tampered", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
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
      const state = await createSignedCallbackState(client.clientId, resource);

      const consent = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
      });
      const response = await submitConsent(oauthApp, testEnv, consent);

      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toContain(REDIRECT_URI);
      expect(response.headers.get("location")).toContain("code=");
      expect(
        new URL(response.headers.get("location")!).searchParams.get("iss"),
      ).toBe("http://localhost");
    });

    it("completes consent after the callback and uses the resulting token at /mcp", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const state = await createSignedCallbackState(
        client.clientId,
        "http://localhost/mcp",
      );

      const consent = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
      });
      const callbackResponse = await submitConsent(oauthApp, testEnv, consent);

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

    it("stores the scopes Sentry actually granted alongside skill-derived grantedScopes", async () => {
      // Sentry returns the token's real scopes in the token response. With
      // only `inspect` selected, skill-derived grantedScopes are read-only,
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
      const state = await createSignedCallbackState(client.clientId);

      const consent = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
      });
      const callbackResponse = await submitConsent(oauthApp, testEnv, consent);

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
      expect(props["grantedSkills"]).toEqual(["inspect"]);
      expect(props["grantedScopes"]).not.toEqual(props["upstreamScopes"]);
    });

    it("completes consent for a scoped resource and uses the token at the same scoped /mcp path", async () => {
      const scopedResource =
        "http://localhost/mcp/sentry-mcp-evals/cloudflare-mcp";
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const state = await createSignedCallbackState(
        client.clientId,
        scopedResource,
      );

      const consent = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
      });
      const callbackResponse = await submitConsent(oauthApp, testEnv, consent);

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

      expect(tokenPayload.resource).toBe(scopedResource);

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

    it("renders the consent screen with the account Sentry signed in", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const state = await createSignedCallbackState(client.clientId);

      const response = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
      });

      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      const html = await response.text();
      expect(html).toContain('<span class="account-name">Test User</span>');
      expect(html).toContain("test@example.com");
      expect(html).toContain('action="/oauth/authorize"');
      expect(html).not.toContain("sentry-access-token");
      expect(exchangeCodeForAccessToken).toHaveBeenCalledOnce();
    });

    it("preselects the skills this client was last approved with", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const otherClient = await createClient(testEnv, "Other Client");
      const firstConsent = await callCallback(oauthApp, testEnv, {
        state: await createSignedCallbackState(client.clientId),
        code: "test-code",
      });
      const approval = await submitConsent(oauthApp, testEnv, firstConsent, {
        skills: ["triage", "project-management"],
      });
      const cookie = approval.headers.get("Set-Cookie")?.split(";")[0];
      assert(cookie, "approval should remember the selected skills");
      expect(cookie).toMatch(/^mcp-skill-preferences=/);

      const sameClient = await (
        await callCallback(oauthApp, testEnv, {
          state: await createSignedCallbackState(client.clientId),
          code: "test-code",
          cookie,
        })
      ).text();
      const differentClient = await (
        await callCallback(oauthApp, testEnv, {
          state: await createSignedCallbackState(otherClient.clientId),
          code: "test-code",
          cookie,
        })
      ).text();

      expect(sameClient).toMatch(/value="triage" checked/);
      expect(sameClient).toMatch(/value="project-management" checked/);
      expect(sameClient).not.toMatch(/value="inspect" checked/);
      expect(differentClient).toMatch(/value="inspect" checked/);
      expect(differentClient).toMatch(/value="triage" checked/);
    });

    it("renders only the requested redirect URI when the client has several", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await testEnv.OAUTH_PROVIDER.createClient({
        clientName: "Test Client",
        redirectUris: [
          REDIRECT_URI,
          "https://example.com/another-callback",
          "https://example.com/fallback-callback",
        ],
        tokenEndpointAuthMethod: "none",
      });

      const response = await callCallback(oauthApp, testEnv, {
        state: await createSignedCallbackState(client.clientId),
        code: "test-code",
      });
      const html = await response.text();

      expect(html).toContain(REDIRECT_URI);
      expect(html).not.toContain("https://example.com/another-callback");
      expect(html).not.toContain("https://example.com/fallback-callback");
      expect(html).toContain(
        "After approval, you will be redirected to <strong>example.com</strong>.",
      );
    });

    it.each([
      ["http://localhost/mcp", null],
      [
        "http://localhost/mcp/test-org",
        "Scoped to <strong>test-org</strong></p>",
      ],
      [
        "http://localhost/mcp/test-org/test-project",
        "Scoped to <strong>test-org</strong> / <strong>test-project</strong>",
      ],
    ])("shows the session scope for resource %s", async (resource, summary) => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);

      const response = await callCallback(oauthApp, testEnv, {
        state: await createSignedCallbackState(client.clientId, resource),
        code: "test-code",
      });
      const html = await response.text();

      if (summary) {
        expect(html).toContain(summary);
      } else {
        expect(html).not.toContain("Session scope");
      }
    });

    it("does not issue a grant until the user approves", async () => {
      const testEnv = createTestEnv();
      const completeAuthorization = vi.spyOn(
        testEnv.OAUTH_PROVIDER,
        "completeAuthorization",
      );
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const state = await createSignedCallbackState(client.clientId);

      await callCallback(oauthApp, testEnv, { state, code: "test-code" });

      expect(completeAuthorization).not.toHaveBeenCalled();
    });

    it("sends switch account back to Sentry with its account prompt", async () => {
      const testEnv = createTestEnv();
      const completeAuthorization = vi.spyOn(
        testEnv.OAUTH_PROVIDER,
        "completeAuthorization",
      );
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const state = await createSignedCallbackState(
        client.clientId,
        "http://localhost/mcp/test-org",
        { req: { state: CLIENT_STATE } },
      );

      const consent = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
      });
      const response = await submitConsent(oauthApp, testEnv, consent, {
        decision: "switch_account",
      });

      expect(response.status).toBe(302);
      expect(response.headers.get("Set-Cookie")).toBeNull();
      const location = new URL(response.headers.get("location")!);
      expect(`${location.origin}${location.pathname}`).toBe(
        "https://sentry.io/oauth/authorize/",
      );
      expect(location.searchParams.get("force_prompt")).toBe("1");
      expect(location.searchParams.get("scope")).toBe(
        Object.keys(SCOPES).join(" "),
      );
      const upstreamState = await verifyAndParseState(
        location.searchParams.get("state")!,
        COOKIE_SECRET,
      );
      expect(upstreamState.req).toMatchObject({
        clientId: client.clientId,
        redirectUri: REDIRECT_URI,
        state: CLIENT_STATE,
        resource: "http://localhost/mcp/test-org",
      });
      expect(upstreamState.req).not.toHaveProperty("upstream");
      expect(completeAuthorization).not.toHaveBeenCalled();
    });

    it("redirects cancel to the client with access_denied", async () => {
      const testEnv = createTestEnv();
      const oauthApp = createTestApp();
      const client = await createClient(testEnv);
      const state = await createSignedCallbackState(
        client.clientId,
        undefined,
        { req: { state: CLIENT_STATE } },
      );

      const consent = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
      });
      const response = await submitConsent(oauthApp, testEnv, consent, {
        decision: "deny",
      });

      expect(response.status).toBe(302);
      const location = new URL(response.headers.get("location")!);
      expect(location.searchParams.get("error")).toBe("access_denied");
      expect(location.searchParams.get("state")).toBe(CLIENT_STATE);
      expect(response.headers.get("Set-Cookie")).toBeNull();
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
      const state = await createSignedCallbackState(client.clientId, resource);

      const response = await callCallback(oauthApp, testEnv, {
        state,
        code: "test-code",
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toContain("Invalid resource parameter");
    });
  });
});
