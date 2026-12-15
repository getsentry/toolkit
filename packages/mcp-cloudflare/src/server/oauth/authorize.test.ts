import { AuthorizationError } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { SCOPES } from "../../constants";
import { SKILL_PREFERENCES_COOKIE_NAME } from "../lib/approval-dialog";
import type { Env } from "../types";
import oauthRoute from "./index";
import { sealState, verifyAndParseState } from "./state";

// Mock the OAuth provider
const mockOAuthProvider = {
  parseAuthRequest: vi.fn(),
  lookupClient: vi.fn(),
  completeAuthorization: vi.fn(),
};

// Create test app with mocked environment
function createTestApp() {
  const app = new Hono<{ Bindings: Env }>();
  app.route("/oauth", oauthRoute);
  return app;
}

const TEST_UPSTREAM = {
  access_token: "upstream-access-token",
  refresh_token: "upstream-refresh-token",
  token_type: "bearer",
  expires_in: 3600,
  expires_at: "2030-01-01T00:00:00.000Z",
  user: { id: "user-123", name: "Test User", email: "test@example.com" },
  scope: "org:read",
};

const CLIENT_REDIRECT = "https://example.com/callback?code=mcp-code";

/**
 * Builds the consent form the callback renders: sealed state with the
 * upstream token, the decision, and the selected skills.
 */
async function createConsentForm(
  oauthReqInfo: Record<string, unknown>,
  secret: string,
  {
    decision = "approve",
    skills = ["inspect"],
  }: { decision?: string; skills?: string[] } = {},
): Promise<FormData> {
  const formData = new FormData();
  formData.append(
    "state",
    await sealState(
      {
        req: { oauthReqInfo, upstream: TEST_UPSTREAM },
        iat: Date.now(),
        exp: Date.now() + 10 * 60 * 1000,
      },
      secret,
    ),
  );
  formData.append("decision", decision);
  for (const skill of skills) {
    formData.append("skill", skill);
  }
  return formData;
}

/** Asserts a redirect to Sentry sign-in and returns the upstream state. */
async function expectUpstreamRedirect(response: Response, secret: string) {
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location")!);
  expect(`${location.origin}${location.pathname}`).toBe(
    "https://sentry.io/oauth/authorize/",
  );
  const upstreamState = await verifyAndParseState(
    location.searchParams.get("state")!,
    secret,
  );
  return { location, upstreamState };
}

/** Returns the props passed to the MCP grant. */
function grantProps(): Record<string, unknown> {
  const call = mockOAuthProvider.completeAuthorization.mock.calls[0];
  assert(call, "completeAuthorization should have been called");
  return call[0].props as Record<string, unknown>;
}

function extractCookiePair(setCookie: string, cookieName: string): string {
  const marker = `${cookieName}=`;
  const start = setCookie.indexOf(marker);
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = setCookie.slice(start);
  const end = rest.indexOf(";");
  return end === -1 ? rest : rest.slice(0, end);
}

async function createSkillPreferenceCookie(
  app: ReturnType<typeof createTestApp>,
  testEnv: Partial<Env>,
  clientId: string,
  skills: string[],
): Promise<string> {
  const formData = await createConsentForm(
    {
      clientId,
      redirectUri: "https://example.com/callback",
      scope: ["read"],
    },
    testEnv.COOKIE_SECRET!,
    { skills },
  );

  const response = await app.fetch(
    new Request("http://localhost/oauth/authorize", {
      method: "POST",
      body: formData,
    }),
    testEnv,
  );
  expect(response.status).toBe(302);

  return extractCookiePair(
    response.headers.get("Set-Cookie") ?? "",
    SKILL_PREFERENCES_COOKIE_NAME,
  );
}

describe("oauth authorize routes", () => {
  let app: ReturnType<typeof createTestApp>;
  let testEnv: Partial<Env>;

  beforeEach(() => {
    vi.clearAllMocks();
    testEnv = {
      OAUTH_PROVIDER: mockOAuthProvider as unknown as Env["OAUTH_PROVIDER"],
      COOKIE_SECRET: "test-cookie-secret-key-for-hmac",
      SENTRY_CLIENT_ID: "test-client-id",
      SENTRY_CLIENT_SECRET: "test-client-secret",
      SENTRY_HOST: "sentry.io",
    };
    mockOAuthProvider.completeAuthorization.mockResolvedValue({
      redirectTo: CLIENT_REDIRECT,
    });
    app = createTestApp();
  });

  describe("GET /oauth/authorize", () => {
    it("sends the browser to sign in on Sentry with the request in signed state", async () => {
      mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
        state: "orig",
      });

      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize"),
        testEnv,
      );

      const { location, upstreamState } = await expectUpstreamRedirect(
        response,
        testEnv.COOKIE_SECRET!,
      );
      expect(location.searchParams.get("client_id")).toBe("test-client-id");
      expect(location.searchParams.get("redirect_uri")).toBe(
        "http://localhost/oauth/callback",
      );
      expect(location.searchParams.get("force_prompt")).toBeNull();
      expect(upstreamState.req).toEqual({
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
        state: "orig",
      });
      expect(mockOAuthProvider.completeAuthorization).not.toHaveBeenCalled();
    });

    // Sentry shows its consent screen for any scope a grant lacks, so a scope
    // set that varies per connection (experimental mode, URL, skills) adds
    // consent prompts and per-connection logic. A scope for an unreleased
    // feature is opt-in through `sentry auth login --scope` until it launches.
    // See "Adding a Sentry Scope" in docs/operations/security.md.
    it.each([
      undefined,
      "http://localhost/mcp",
      "http://localhost/mcp?experimental=1",
      "http://localhost/mcp/sentry?experimental=1",
      "http://localhost/mcp/sentry/backend?experimental=1",
    ])("asks Sentry for exactly SCOPES for resource %s", async (resource) => {
      mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
        state: "orig",
      });
      const url = new URL("http://localhost/oauth/authorize");
      if (resource) url.searchParams.set("resource", resource);

      const response = await app.fetch(new Request(url), testEnv);

      const { location } = await expectUpstreamRedirect(
        response,
        testEnv.COOKIE_SECRET!,
      );
      expect(location.searchParams.get("scope")).toBe(
        Object.keys(SCOPES).join(" "),
      );
    });

    it.each([
      [undefined, null],
      ["none", null],
      ["select_account", "1"],
      ["consent", "1"],
      ["login", "1"],
      ["login consent", "1"],
    ])(
      "maps prompt=%s to Sentry force_prompt=%s",
      async (prompt, forcePrompt) => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          state: "orig",
        });

        const url = new URL("http://localhost/oauth/authorize");
        if (prompt) url.searchParams.set("prompt", prompt);
        const response = await app.fetch(new Request(url), testEnv);

        const { location, upstreamState } = await expectUpstreamRedirect(
          response,
          testEnv.COOKIE_SECRET!,
        );
        expect(location.searchParams.get("force_prompt")).toBe(forcePrompt);
        expect(upstreamState.req).not.toHaveProperty("forcePrompt");
      },
    );

    it.each([
      ["no hint", [], null, null],
      ["a hint", ["example-idp"], "example-idp", "1"],
      ["a repeated hint", ["example-idp", "other-idp"], null, null],
      ["an empty hint", [""], null, null],
      ["a URL hint", ["https://idp.example.com"], null, null],
      ["an overlong hint", ["a".repeat(65)], null, null],
    ])(
      "forwards %s to Sentry as idp_hint=%s",
      async (_label, hints, idpHint, forcePrompt) => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          state: "orig",
        });

        const url = new URL("http://localhost/oauth/authorize");
        for (const hint of hints) url.searchParams.append("idp_hint", hint);
        const response = await app.fetch(new Request(url), testEnv);

        const { location, upstreamState } = await expectUpstreamRedirect(
          response,
          testEnv.COOKIE_SECRET!,
        );
        expect(location.searchParams.get("idp_hint")).toBe(idpHint);
        expect(location.searchParams.get("force_prompt")).toBe(forcePrompt);
        expect(upstreamState.req).not.toHaveProperty("idpHint");
      },
    );

    it("gives the sign-in on Sentry 30 minutes to finish", async () => {
      mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
        state: "orig",
      });

      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize"),
        testEnv,
      );

      const { upstreamState } = await expectUpstreamRedirect(
        response,
        testEnv.COOKIE_SECRET!,
      );
      expect(upstreamState.exp - upstreamState.iat).toBe(30 * 60 * 1000);
    });

    it("renders a local 400 for an AuthorizationError with no redirectUri, without throwing", async () => {
      mockOAuthProvider.parseAuthRequest.mockRejectedValueOnce(
        new AuthorizationError("invalid_request", {
          description: "client_id is required",
        }),
      );

      const request = new Request("http://localhost/oauth/authorize", {
        method: "GET",
      });
      const response = await app.fetch(request, testEnv);

      expect(response.status).toBe(400);
      expect(await response.text()).toBe("client_id is required");
    });

    it("redirects an AuthorizationError back to the client once redirectUri is validated", async () => {
      mockOAuthProvider.parseAuthRequest.mockRejectedValueOnce(
        new AuthorizationError("invalid_scope", {
          description: "Requested scope is not supported",
          redirectUri: "https://example.com/callback",
          state: "orig",
        }),
      );

      const request = new Request("http://localhost/oauth/authorize", {
        method: "GET",
      });
      const response = await app.fetch(request, testEnv);

      expect(response.status).toBe(302);
      const location = new URL(response.headers.get("location")!);
      expect(location.origin + location.pathname).toBe(
        "https://example.com/callback",
      );
      expect(location.searchParams.get("error")).toBe("invalid_scope");
      expect(location.searchParams.get("error_description")).toBe(
        "Requested scope is not supported",
      );
      expect(location.searchParams.get("state")).toBe("orig");
      // No issuer on the error itself; falls back to the request origin so
      // the redirect still carries RFC 9207 `iss`.
      expect(location.searchParams.get("iss")).toBe("http://localhost");
    });

    it("rejects redirect URIs with a userinfo component", async () => {
      mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
        clientId: "test-client",
        redirectUri: "https://mcp.sentry.dev@example.io/callback",
        scope: ["read"],
        state: "orig",
      });

      const request = new Request("http://localhost/oauth/authorize", {
        method: "GET",
      });
      const response = await app.fetch(request, testEnv);

      expect(response.status).toBe(400);
      expect(await response.text()).toBe("Invalid redirect URI");
      expect(mockOAuthProvider.lookupClient).not.toHaveBeenCalled();
    });
  });

  describe("POST /oauth/authorize", () => {
    beforeEach(() => {
      mockOAuthProvider.lookupClient.mockResolvedValue({
        clientId: "test-client",
        clientName: "Test Client",
        redirectUris: ["https://example.com/callback"],
        tokenEndpointAuthMethod: "client_secret_basic",
      });
    });
    it("rejects redirect URIs with a userinfo component", async () => {
      const oauthReqInfo = {
        clientId: "test-client",
        redirectUri: "https://mcp.sentry.dev@example.io/callback",
        scope: ["read"],
        state: "original-state",
      };
      const formData = await createConsentForm(
        oauthReqInfo,
        testEnv.COOKIE_SECRET!,
      );
      const request = new Request("http://localhost/oauth/authorize", {
        method: "POST",
        body: formData,
      });
      const response = await app.fetch(request, testEnv);

      expect(response.status).toBe(400);
      expect(await response.text()).toBe("Invalid redirect URI");
    });

    it("accepts an ephemeral loopback port against a portless CIMD registration", async () => {
      mockOAuthProvider.lookupClient.mockResolvedValue({
        clientId: "https://claude.ai/oauth/claude-code-client-metadata",
        clientName: "Claude Code",
        redirectUris: [
          "http://localhost/callback",
          "http://127.0.0.1/callback",
        ],
        tokenEndpointAuthMethod: "none",
      });
      const oauthReqInfo = {
        clientId: "https://claude.ai/oauth/claude-code-client-metadata",
        redirectUri: "http://localhost:3118/callback",
        scope: ["org:read"],
        state: "original-state",
      };
      const formData = await createConsentForm(
        oauthReqInfo,
        testEnv.COOKIE_SECRET!,
        { skills: [] },
      );
      formData.append("skill", "triage");
      const request = new Request("http://localhost/oauth/authorize", {
        method: "POST",
        body: formData,
      });
      const response = await app.fetch(request, testEnv);

      expect(response.status).toBe(302);
    });

    it("issues the grant with the selected skills and the sealed upstream token", async () => {
      const oauthReqInfo = {
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read", "write"],
        state: "original-state",
      };
      const formData = await createConsentForm(
        oauthReqInfo,
        testEnv.COOKIE_SECRET!,
        { skills: ["triage", "project-management"] },
      );

      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        }),
        testEnv,
      );

      expect(response.status).toBe(302);
      const location = new URL(response.headers.get("location")!);
      expect(`${location.origin}${location.pathname}`).toBe(
        "https://example.com/callback",
      );
      expect(location.searchParams.get("code")).toBe("mcp-code");
      expect(location.searchParams.get("iss")).toBe("http://localhost");

      const call = mockOAuthProvider.completeAuthorization.mock.calls[0];
      assert(call, "completeAuthorization should have been called");
      expect(call[0]).toMatchObject({
        request: { ...oauthReqInfo, skills: ["triage", "project-management"] },
        userId: "user-123",
        metadata: { label: "Test User" },
        scope: ["read", "write"],
        revokeExistingGrants: false,
      });
      expect(grantProps()).toMatchObject({
        id: "user-123",
        accessToken: "upstream-access-token",
        refreshToken: "upstream-refresh-token",
        clientId: "test-client",
        clientName: "Test Client",
        grantedSkills: ["triage", "project-management"],
        upstreamScopes: ["org:read"],
        constraintOrganizationSlug: null,
        constraintProjectSlug: null,
      });
    });

    it("sends switch account back to Sentry with its account prompt", async () => {
      const oauthReqInfo = {
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
        state: "original-state",
        resource: "http://localhost/mcp/test-org",
      };
      const formData = await createConsentForm(
        oauthReqInfo,
        testEnv.COOKIE_SECRET!,
        { decision: "switch_account" },
      );

      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        }),
        testEnv,
      );

      const { location, upstreamState } = await expectUpstreamRedirect(
        response,
        testEnv.COOKIE_SECRET!,
      );
      expect(location.searchParams.get("force_prompt")).toBe("1");
      expect(location.searchParams.get("scope")).toBe(
        Object.keys(SCOPES).join(" "),
      );
      expect(upstreamState.req).toEqual(oauthReqInfo);
      expect(upstreamState.exp - upstreamState.iat).toBe(30 * 60 * 1000);
      expect(response.headers.get("Set-Cookie")).toBeNull();
      expect(mockOAuthProvider.completeAuthorization).not.toHaveBeenCalled();
    });

    it("uses submitted skills rather than remembered skills for the grant", async () => {
      const preferenceCookie = await createSkillPreferenceCookie(
        app,
        testEnv,
        "test-client",
        ["project-management"],
      );
      mockOAuthProvider.completeAuthorization.mockClear();
      const formData = await createConsentForm(
        {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read", "write"],
          state: "original-state",
        },
        testEnv.COOKIE_SECRET!,
        { skills: ["triage"] },
      );

      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize", {
          method: "POST",
          headers: { Cookie: preferenceCookie },
          body: formData,
        }),
        testEnv,
      );

      expect(response.status).toBe(302);
      expect(grantProps()["grantedSkills"]).toEqual(["triage"]);
    });

    it("rejects an approval with no skills selected", async () => {
      const formData = await createConsentForm(
        {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          state: "original-state",
        },
        testEnv.COOKIE_SECRET!,
        { skills: [] },
      );

      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        }),
        testEnv,
      );

      expect(response.status).toBe(400);
      expect(await response.text()).toContain(
        "You must select at least one valid permission",
      );
      expect(mockOAuthProvider.completeAuthorization).not.toHaveBeenCalled();
    });

    it("remembers the selected skills on approval", async () => {
      const formData = await createConsentForm(
        {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
        },
        testEnv.COOKIE_SECRET!,
      );

      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        }),
        testEnv,
      );

      const setCookie = response.headers.get("Set-Cookie");
      expect(setCookie).toContain(`${SKILL_PREFERENCES_COOKIE_NAME}=`);
      expect(setCookie).not.toContain("mcp-approved-clients=");
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("Secure");
      expect(setCookie).toContain("SameSite=Lax");
    });

    it("redirects cancel to the client with access_denied", async () => {
      const formData = await createConsentForm(
        {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          state: "original-state",
        },
        testEnv.COOKIE_SECRET!,
        { decision: "deny" },
      );

      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        }),
        testEnv,
      );

      expect(response.status).toBe(302);
      expect(response.headers.get("Set-Cookie")).toBeNull();
      const redirectUrl = new URL(response.headers.get("location")!);
      expect(redirectUrl.origin).toBe("https://example.com");
      expect(redirectUrl.pathname).toBe("/callback");
      expect(redirectUrl.searchParams.get("error")).toBe("access_denied");
      expect(redirectUrl.searchParams.get("state")).toBe("original-state");
      expect(mockOAuthProvider.completeAuthorization).not.toHaveBeenCalled();
    });
  });

  describe("POST /oauth/authorize (CSRF/validation)", () => {
    it("should reject invalid encoded state (bad base64/json)", async () => {
      const formData = new FormData();
      formData.append("state", "%%%INVALID-BASE64%%%");
      const request = new Request("http://localhost/oauth/authorize", {
        method: "POST",
        body: formData,
      });
      const response = await app.fetch(request, testEnv);
      expect(response.status).toBe(400);
      const text = await response.text();
      expect(text).toBe("Invalid request");
    });
  });

  describe("Resource parameter validation (RFC 8707)", () => {
    describe("GET /oauth/authorize", () => {
      it("should allow request without resource parameter", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
        });

        const request = new Request("http://localhost/oauth/authorize", {
          method: "GET",
        });
        const response = await app.fetch(request, testEnv);

        const { upstreamState } = await expectUpstreamRedirect(
          response,
          testEnv.COOKIE_SECRET!,
        );
        expect(upstreamState.req).not.toHaveProperty("resource");
      });

      it("should allow request with valid resource parameter", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp",
        });

        const request = new Request(
          "http://localhost/oauth/authorize?resource=http://localhost/mcp",
          { method: "GET" },
        );
        const response = await app.fetch(request, testEnv);

        const { upstreamState } = await expectUpstreamRedirect(
          response,
          testEnv.COOKIE_SECRET!,
        );
        expect(upstreamState.req["resource"]).toBe("http://localhost/mcp");
      });

      it("should reject request with origin-only resource parameter", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost",
        });

        const request = new Request(
          "http://localhost/oauth/authorize?resource=http://localhost",
          { method: "GET" },
        );
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        const locationUrl = new URL(location!);
        expect(locationUrl.searchParams.get("error")).toBe("invalid_target");
      });

      it("should reject request with origin-only resource parameter and trailing slash", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/",
        });

        const url = new URL("http://localhost/oauth/authorize");
        url.searchParams.set("resource", "http://localhost/");

        const request = new Request(url, { method: "GET" });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        const locationUrl = new URL(location!);
        expect(locationUrl.searchParams.get("error")).toBe("invalid_target");
      });

      it("should allow request with path-specific query resource parameter", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp?experimental=1",
        });

        const url = new URL("http://localhost/oauth/authorize");
        url.searchParams.set("resource", "http://localhost/mcp?experimental=1");

        const request = new Request(url, { method: "GET" });
        const response = await app.fetch(request, testEnv);

        const { upstreamState } = await expectUpstreamRedirect(
          response,
          testEnv.COOKIE_SECRET!,
        );
        expect(upstreamState.req["resource"]).toBe(
          "http://localhost/mcp?experimental=1",
        );
      });

      // Regression: Claude plugin MCP URL is /mcp?utm_source=plugin. The AS
      // must accept that exact resource indicator and must not emit
      // invalid_target just because the issuer is query-free.
      it("should allow request with plugin utm_source resource parameter", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp?utm_source=plugin",
        });

        const url = new URL("http://localhost/oauth/authorize");
        url.searchParams.set(
          "resource",
          "http://localhost/mcp?utm_source=plugin",
        );

        const request = new Request(url, { method: "GET" });
        const response = await app.fetch(request, testEnv);

        const { upstreamState } = await expectUpstreamRedirect(
          response,
          testEnv.COOKIE_SECRET!,
        );
        expect(upstreamState.req["resource"]).toBe(
          "http://localhost/mcp?utm_source=plugin",
        );
      });

      it("should allow request with organization-scoped resource parameter", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp/test-org",
        });

        const url = new URL("http://localhost/oauth/authorize");
        url.searchParams.set("resource", "http://localhost/mcp/test-org");

        const request = new Request(url, { method: "GET" });
        const response = await app.fetch(request, testEnv);

        const { upstreamState } = await expectUpstreamRedirect(
          response,
          testEnv.COOKIE_SECRET!,
        );
        expect(upstreamState.req["resource"]).toBe(
          "http://localhost/mcp/test-org",
        );
      });

      it("should allow request with project-scoped resource parameter", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp/test-org/test-project",
        });

        const url = new URL("http://localhost/oauth/authorize");
        url.searchParams.set(
          "resource",
          "http://localhost/mcp/test-org/test-project",
        );

        const request = new Request(url, { method: "GET" });
        const response = await app.fetch(request, testEnv);

        const { upstreamState } = await expectUpstreamRedirect(
          response,
          testEnv.COOKIE_SECRET!,
        );
        expect(upstreamState.req["resource"]).toBe(
          "http://localhost/mcp/test-org/test-project",
        );
      });

      it("should reject request with invalid resource hostname", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          state: "test-state",
        });

        const request = new Request(
          "http://localhost/oauth/authorize?resource=https://attacker.com/mcp&redirect_uri=https://example.com/callback&state=test-state",
          { method: "GET" },
        );
        const response = await app.fetch(request, testEnv);

        // Should redirect with error
        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        expect(location).toBeTruthy();

        const locationUrl = new URL(location!);
        expect(locationUrl.origin).toBe("https://example.com");
        expect(locationUrl.searchParams.get("error")).toBe("invalid_target");
        expect(locationUrl.searchParams.get("error_description")).toContain(
          "resource parameter",
        );
        expect(locationUrl.searchParams.get("state")).toBe("test-state");
      });

      it("should reject request with invalid resource path", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
        });

        const request = new Request(
          "http://localhost/oauth/authorize?resource=http://localhost/api&redirect_uri=https://example.com/callback",
          { method: "GET" },
        );
        const response = await app.fetch(request, testEnv);

        // Should redirect with error
        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        const locationUrl = new URL(location!);
        expect(locationUrl.searchParams.get("error")).toBe("invalid_target");
      });

      it("should reject request with empty fragment resource", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          state: "test-state",
        });

        const url = new URL("http://localhost/oauth/authorize");
        url.searchParams.set("resource", "http://localhost#");
        url.searchParams.set("redirect_uri", "https://example.com/callback");
        url.searchParams.set("state", "test-state");

        const request = new Request(url, { method: "GET" });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        const locationUrl = new URL(location!);
        expect(locationUrl.searchParams.get("error")).toBe("invalid_target");
        expect(locationUrl.searchParams.get("state")).toBe("test-state");
      });

      it("should return 400 if invalid resource but no redirect_uri", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          scope: ["read"],
        });

        const request = new Request(
          "http://localhost/oauth/authorize?resource=https://attacker.com/mcp",
          { method: "GET" },
        );
        const response = await app.fetch(request, testEnv);

        // Should return direct error
        expect(response.status).toBe(400);
        const text = await response.text();
        expect(text).toContain("Invalid resource parameter");
      });
    });

    describe("POST /oauth/authorize", () => {
      beforeEach(() => {
        mockOAuthProvider.lookupClient.mockResolvedValue({
          clientId: "test-client",
          clientName: "Test Client",
          redirectUris: ["https://example.com/callback"],
        });
      });

      it("should allow request without resource parameter", async () => {
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
        };
        const formData = await createConsentForm(
          oauthReqInfo,
          testEnv.COOKIE_SECRET!,
        );

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        expect(location).toContain(CLIENT_REDIRECT);
      });

      it("should allow request with valid resource parameter", async () => {
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp",
        };
        const formData = await createConsentForm(
          oauthReqInfo,
          testEnv.COOKIE_SECRET!,
        );

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        expect(location).toContain(CLIENT_REDIRECT);
      });

      it("should reject request with origin-only resource parameter", async () => {
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost",
        };
        const formData = await createConsentForm(
          oauthReqInfo,
          testEnv.COOKIE_SECRET!,
        );

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        const locationUrl = new URL(location!);
        expect(locationUrl.searchParams.get("error")).toBe("invalid_target");
      });

      it("should allow request with path-specific query resource parameter", async () => {
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp?experimental=1",
        };
        const formData = await createConsentForm(
          oauthReqInfo,
          testEnv.COOKIE_SECRET!,
        );

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        expect(location).toContain(CLIENT_REDIRECT);
      });

      // Regression: consent approval must also accept the plugin-attributed
      // resource and continue upstream rather than redirecting invalid_target.
      it("should allow approval with plugin utm_source resource parameter", async () => {
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp?utm_source=plugin",
        };
        const formData = await createConsentForm(
          oauthReqInfo,
          testEnv.COOKIE_SECRET!,
        );

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        expect(location).toBeTruthy();
        const locationUrl = new URL(location!);
        expect(locationUrl.searchParams.get("error")).not.toBe(
          "invalid_target",
        );
        expect(location).toContain(CLIENT_REDIRECT);
      });

      it("should allow request with organization-scoped resource parameter", async () => {
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp/test-org",
        };
        const formData = await createConsentForm(
          oauthReqInfo,
          testEnv.COOKIE_SECRET!,
        );

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        expect(location).toContain(CLIENT_REDIRECT);
      });

      it("should allow request with project-scoped resource parameter", async () => {
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp/test-org/test-project",
        };
        const formData = await createConsentForm(
          oauthReqInfo,
          testEnv.COOKIE_SECRET!,
        );

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        expect(location).toContain(CLIENT_REDIRECT);
      });

      it("should reject request with invalid resource hostname", async () => {
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "https://attacker.com/mcp",
          state: "test-state",
        };
        const formData = await createConsentForm(
          oauthReqInfo,
          testEnv.COOKIE_SECRET!,
        );

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        // Should redirect with error
        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        expect(location).toBeTruthy();

        const locationUrl = new URL(location!);
        expect(locationUrl.origin).toBe("https://example.com");
        expect(locationUrl.searchParams.get("error")).toBe("invalid_target");
        expect(locationUrl.searchParams.get("state")).toBe("test-state");
      });

      it("should reject request with invalid resource path", async () => {
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/oauth",
        };
        const formData = await createConsentForm(
          oauthReqInfo,
          testEnv.COOKIE_SECRET!,
        );

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        // Should redirect with error
        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        const locationUrl = new URL(location!);
        expect(locationUrl.searchParams.get("error")).toBe("invalid_target");
      });

      it("should reject request with empty fragment resource", async () => {
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost#",
          state: "test-state",
        };
        const formData = await createConsentForm(
          oauthReqInfo,
          testEnv.COOKIE_SECRET!,
        );

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        const locationUrl = new URL(location!);
        expect(locationUrl.searchParams.get("error")).toBe("invalid_target");
        expect(locationUrl.searchParams.get("state")).toBe("test-state");
      });

      it("should prevent open redirect with unregistered redirectUri and invalid resource", async () => {
        // Validates redirectUri before resource to prevent open redirects
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://attacker.com/malicious",
          scope: ["read"],
          resource: "https://attacker.com/mcp",
          state: "test-state",
        };
        const formData = await createConsentForm(
          oauthReqInfo,
          testEnv.COOKIE_SECRET!,
        );

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(400);
        const text = await response.text();
        expect(text).toContain("Invalid redirect URI");
      });
    });
  });
});
