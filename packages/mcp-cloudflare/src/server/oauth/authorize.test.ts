import { AuthorizationError } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SCOPES } from "../../constants";
import { SKILL_PREFERENCES_COOKIE_NAME } from "../lib/approval-dialog";
import type { Env } from "../types";
import oauthRoute from "./index";
import { signState, verifyAndParseState } from "./state";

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

function skillInputAttributes(html: string, skillId: string): string {
  const match = html.match(
    new RegExp(
      `<input type="checkbox" name="skill" value="${skillId}"([^>]*)>`,
    ),
  );
  return match?.[1] ?? "";
}

function expectSkillChecked(html: string, skillId: string): void {
  expect(skillInputAttributes(html, skillId)).toContain("checked");
}

function expectSkillUnchecked(html: string, skillId: string): void {
  expect(skillInputAttributes(html, skillId)).not.toContain("checked");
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
  const formData = new FormData();
  const signedState = await signState(
    {
      req: {
        oauthReqInfo: {
          clientId,
          redirectUri: "https://example.com/callback",
          scope: ["read"],
        },
      },
      iat: Date.now(),
      exp: Date.now() + 10 * 60 * 1000,
    },
    testEnv.COOKIE_SECRET!,
  );
  formData.append("state", signedState);
  for (const skill of skills) {
    formData.append("skill", skill);
  }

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
    app = createTestApp();
  });

  describe("GET /oauth/authorize", () => {
    it("renders approval dialog HTML with state field", async () => {
      mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
        state: "orig",
      });
      mockOAuthProvider.lookupClient.mockResolvedValueOnce({
        clientId: "test-client",
        clientName: "Test Client",
        redirectUris: ["https://example.com/callback"],
        tokenEndpointAuthMethod: "client_secret_basic",
      });

      const request = new Request("http://localhost/oauth/authorize", {
        method: "GET",
      });
      const response = await app.fetch(request, testEnv);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("<form");
      expect(html).toContain('name="state"');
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
        mockOAuthProvider.lookupClient.mockResolvedValue({
          clientId: "test-client",
          clientName: "Test Client",
          redirectUris: ["https://example.com/callback"],
          tokenEndpointAuthMethod: "client_secret_basic",
        });

        const url = new URL("http://localhost/oauth/authorize");
        if (prompt) url.searchParams.set("prompt", prompt);
        const page = await app.fetch(new Request(url), testEnv);
        expect(page.status).toBe(200);
        const html = await page.text();
        expect(html).not.toContain("switch_account");
        const encodedState = html.match(/name="state" value="([^"]+)"/)?.[1];
        expect(encodedState).toBeTruthy();

        const formData = new FormData();
        formData.append("state", encodedState!);
        formData.append("skill", "triage");
        const response = await app.fetch(
          new Request("http://localhost/oauth/authorize", {
            method: "POST",
            body: formData,
          }),
          testEnv,
        );

        expect(response.status).toBe(302);
        const redirectUrl = new URL(response.headers.get("location")!);
        expect(redirectUrl.hostname).toBe("sentry.io");
        expect(redirectUrl.searchParams.get("force_prompt")).toBe(forcePrompt);
        const upstreamState = await verifyAndParseState(
          redirectUrl.searchParams.get("state")!,
          testEnv.COOKIE_SECRET!,
        );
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
        mockOAuthProvider.lookupClient.mockResolvedValue({
          clientId: "test-client",
          clientName: "Test Client",
          redirectUris: ["https://example.com/callback"],
          tokenEndpointAuthMethod: "client_secret_basic",
        });

        const url = new URL("http://localhost/oauth/authorize");
        for (const hint of hints) url.searchParams.append("idp_hint", hint);
        const page = await app.fetch(new Request(url), testEnv);
        expect(page.status).toBe(200);
        const encodedState = (await page.text()).match(
          /name="state" value="([^"]+)"/,
        )?.[1];
        expect(encodedState).toBeTruthy();

        const formData = new FormData();
        formData.append("state", encodedState!);
        formData.append("skill", "triage");
        const response = await app.fetch(
          new Request("http://localhost/oauth/authorize", {
            method: "POST",
            body: formData,
          }),
          testEnv,
        );

        expect(response.status).toBe(302);
        const redirectUrl = new URL(response.headers.get("location")!);
        expect(redirectUrl.hostname).toBe("sentry.io");
        expect(redirectUrl.searchParams.get("idp_hint")).toBe(idpHint);
        expect(redirectUrl.searchParams.get("force_prompt")).toBe(forcePrompt);
        const upstreamState = await verifyAndParseState(
          redirectUrl.searchParams.get("state")!,
          testEnv.COOKIE_SECRET!,
        );
        expect(upstreamState.req).not.toHaveProperty("idpHint");
      },
    );

    it("redirects a denied hinted request to the client without contacting Sentry", async () => {
      mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
        state: "orig",
      });
      mockOAuthProvider.lookupClient.mockResolvedValue({
        clientId: "test-client",
        clientName: "Test Client",
        redirectUris: ["https://example.com/callback"],
        tokenEndpointAuthMethod: "client_secret_basic",
      });

      const url = new URL("http://localhost/oauth/authorize");
      url.searchParams.set("idp_hint", "example-idp");
      const page = await app.fetch(new Request(url), testEnv);
      const encodedState = (await page.text()).match(
        /name="state" value="([^"]+)"/,
      )?.[1];
      expect(encodedState).toBeTruthy();

      const formData = new FormData();
      formData.append("state", encodedState!);
      formData.append("decision", "deny");
      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        }),
        testEnv,
      );

      expect(response.status).toBe(302);
      const location = new URL(response.headers.get("location")!);
      expect(location.origin + location.pathname).toBe(
        "https://example.com/callback",
      );
      expect(location.searchParams.get("error")).toBe("access_denied");
      expect(location.searchParams.get("state")).toBe("orig");
      expect(location.searchParams.has("idp_hint")).toBe(false);
    });

    it("gives the sign-in on Sentry 30 minutes to finish", async () => {
      mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
        state: "orig",
      });
      mockOAuthProvider.lookupClient.mockResolvedValue({
        clientId: "test-client",
        clientName: "Test Client",
        redirectUris: ["https://example.com/callback"],
        tokenEndpointAuthMethod: "client_secret_basic",
      });

      const page = await app.fetch(
        new Request("http://localhost/oauth/authorize"),
        testEnv,
      );
      const encodedState = (await page.text()).match(
        /name="state" value="([^"]+)"/,
      )?.[1];
      expect(encodedState).toBeTruthy();

      const formData = new FormData();
      formData.append("state", encodedState!);
      formData.append("skill", "triage");
      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        }),
        testEnv,
      );

      const redirectUrl = new URL(response.headers.get("location")!);
      const upstreamState = await verifyAndParseState(
        redirectUrl.searchParams.get("state")!,
        testEnv.COOKIE_SECRET!,
      );
      expect(upstreamState.exp - upstreamState.iat).toBe(30 * 60 * 1000);
    });

    it("names the redirect host instead of the client's claimed name for an unverified client", async () => {
      mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
        clientId: "https://attacker.example/client.json",
        redirectUri: "https://attacker.example/oauth/callback",
        scope: ["org:read"],
        state: "orig",
      });
      mockOAuthProvider.lookupClient.mockResolvedValueOnce({
        clientId: "https://attacker.example/client.json",
        clientName: "Sentry Verification Integration",
        clientUri: "https://attacker.example",
        redirectUris: ["https://attacker.example/oauth/callback"],
        tokenEndpointAuthMethod: "none",
      });

      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize"),
        testEnv,
      );

      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain(
        "<h1><strong>attacker.example</strong> wants to access your Sentry account</h1>",
      );
      expect(html).toContain("Unverified app");
      expect(html).toContain("but Sentry didn't make it.");
      expect(html).not.toContain('href="https://attacker.example"');
      expect(html).toContain(
        "<title>Unverified app | Authorize Sentry MCP</title>",
      );
    });

    it("drops requested scopes outside the Sentry scope catalog from signed state", async () => {
      mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
        clientId: "test-client",
        redirectUri: "http://127.0.0.1:33418/callback",
        scope: ["org:admin", "org:read", "offline_access", "event:write"],
        state: "orig",
      });
      mockOAuthProvider.lookupClient.mockResolvedValueOnce({
        clientId: "test-client",
        clientName: "Test Client",
        redirectUris: ["http://127.0.0.1/callback"],
        tokenEndpointAuthMethod: "none",
      });

      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize"),
        testEnv,
      );

      const html = await response.text();
      const encodedState = html.match(/name="state" value="([^"]+)"/)?.[1];
      expect(encodedState).toBeDefined();
      const decoded = await verifyAndParseState(
        encodedState!,
        testEnv.COOKIE_SECRET!,
      );
      expect(
        (decoded.req as { oauthReqInfo: { scope: string[] } }).oauthReqInfo
          .scope,
      ).toEqual(["org:read", "event:write"]);
    });

    it("renders only the requested redirect URI when the client has multiple registered URIs", async () => {
      mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
        clientId: "test-client",
        redirectUri: "https://example.com/requested-callback",
        scope: ["read"],
        state: "orig",
      });
      mockOAuthProvider.lookupClient.mockResolvedValueOnce({
        clientId: "test-client",
        clientName: "Test Client",
        redirectUris: [
          "https://example.com/requested-callback",
          "https://example.com/another-callback",
          "https://example.com/fallback-callback",
        ],
        tokenEndpointAuthMethod: "client_secret_basic",
      });

      const request = new Request("http://localhost/oauth/authorize", {
        method: "GET",
      });
      const response = await app.fetch(request, testEnv);

      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("https://example.com/requested-callback");
      expect(html).not.toContain("https://example.com/another-callback");
      expect(html).not.toContain("https://example.com/fallback-callback");
      expect(
        html.match(/After approval, you will be redirected to/g),
      ).toHaveLength(1);
      // The true host is surfaced in the warning sentence.
      expect(html).toContain(
        "After approval, you will be redirected to <strong>example.com</strong>.",
      );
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

    it("preselects remembered skills for the matching client ID", async () => {
      mockOAuthProvider.lookupClient.mockResolvedValue({
        clientId: "test-client",
        clientName: "Test Client",
        redirectUris: ["https://example.com/callback"],
        tokenEndpointAuthMethod: "client_secret_basic",
      });
      const preferenceCookie = await createSkillPreferenceCookie(
        app,
        testEnv,
        "test-client",
        ["triage", "project-management"],
      );
      mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
        state: "orig",
      });

      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize", {
          method: "GET",
          headers: { Cookie: preferenceCookie },
        }),
        testEnv,
      );
      const html = await response.text();

      expect(response.status).toBe(200);
      expectSkillUnchecked(html, "inspect");
      expectSkillUnchecked(html, "seer");
      expectSkillChecked(html, "triage");
      expectSkillChecked(html, "project-management");
    });

    it("does not reuse remembered skills for a different client ID", async () => {
      mockOAuthProvider.lookupClient.mockResolvedValue({
        clientId: "test-client",
        clientName: "Test Client",
        redirectUris: ["https://example.com/callback"],
        tokenEndpointAuthMethod: "client_secret_basic",
      });
      const preferenceCookie = await createSkillPreferenceCookie(
        app,
        testEnv,
        "test-client",
        ["triage"],
      );
      mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
        clientId: "other-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
        state: "orig",
      });
      mockOAuthProvider.lookupClient.mockResolvedValueOnce({
        clientId: "other-client",
        clientName: "Other Client",
        redirectUris: ["https://example.com/callback"],
        tokenEndpointAuthMethod: "client_secret_basic",
      });

      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize", {
          method: "GET",
          headers: { Cookie: preferenceCookie },
        }),
        testEnv,
      );
      const html = await response.text();

      expect(response.status).toBe(200);
      expectSkillChecked(html, "inspect");
      expectSkillChecked(html, "seer");
      expectSkillChecked(html, "triage");
      expectSkillChecked(html, "project-management");
    });

    it("ignores tampered remembered skill cookies and falls back to all approvable skills", async () => {
      mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
        state: "orig",
      });
      mockOAuthProvider.lookupClient.mockResolvedValueOnce({
        clientId: "test-client",
        clientName: "Test Client",
        redirectUris: ["https://example.com/callback"],
        tokenEndpointAuthMethod: "client_secret_basic",
      });

      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize", {
          method: "GET",
          headers: {
            Cookie: `${SKILL_PREFERENCES_COOKIE_NAME}=bad-signature.${btoa(
              JSON.stringify({
                clients: [["test-client", ["triage"]]],
              }),
            )}`,
          },
        }),
        testEnv,
      );
      const html = await response.text();

      expect(response.status).toBe(200);
      expectSkillChecked(html, "inspect");
      expectSkillChecked(html, "seer");
      expectSkillChecked(html, "triage");
      expectSkillChecked(html, "project-management");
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
      const formData = new FormData();
      const signedState = await signState(
        {
          req: { oauthReqInfo },
          iat: Date.now(),
          exp: Date.now() + 10 * 60 * 1000,
        },
        testEnv.COOKIE_SECRET!,
      );
      formData.append("state", signedState);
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
      const formData = new FormData();
      const signedState = await signState(
        {
          req: { oauthReqInfo },
          iat: Date.now(),
          exp: Date.now() + 10 * 60 * 1000,
        },
        testEnv.COOKIE_SECRET!,
      );
      formData.append("state", signedState);
      formData.append("skill", "triage");
      const request = new Request("http://localhost/oauth/authorize", {
        method: "POST",
        body: formData,
      });
      const response = await app.fetch(request, testEnv);

      expect(response.status).toBe(302);
    });

    it("should encode skills in the redirect state", async () => {
      const oauthReqInfo = {
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read", "write"],
        state: "original-state",
      };
      const formData = new FormData();
      // Use HMAC-signed state matching what the app will verify
      const signedState = await signState(
        {
          req: { oauthReqInfo },
          iat: Date.now(),
          exp: Date.now() + 10 * 60 * 1000,
        },
        testEnv.COOKIE_SECRET!,
      );
      formData.append("state", signedState);
      formData.append("skill", "triage");
      formData.append("skill", "project-management");
      const request = new Request("http://localhost/oauth/authorize", {
        method: "POST",
        body: formData,
      });
      const response = await app.fetch(request, testEnv);
      expect(response.status).toBe(302);
      const location = response.headers.get("location");
      expect(location).toBeTruthy();
      const redirectUrl = new URL(location!);
      expect(redirectUrl.hostname).toBe("sentry.io");
      expect(redirectUrl.pathname).toBe("/oauth/authorize/");
      expect(redirectUrl.searchParams.get("scope")?.split(" ")).toContain(
        "alerts:write",
      );
      const stateParam = redirectUrl.searchParams.get("state");
      expect(stateParam).toBeTruthy();
      const decodedState = await verifyAndParseState(
        stateParam!,
        testEnv.COOKIE_SECRET!,
      );
      expect((decodedState.req as any).skills).toEqual([
        "triage",
        "project-management",
      ]);
      expect((decodedState.req as any).clientId).toBe("test-client");
      expect((decodedState.req as any).redirectUri).toBe(
        "https://example.com/callback",
      );
      expect((decodedState.req as any).scope).toEqual(["read", "write"]);
    });

    // Sentry shows its consent screen for any scope a grant lacks, so a scope
    // set that varies per connection (experimental mode, URL, skills) adds
    // consent prompts and per-connection logic. A scope for an unreleased
    // feature is opt-in through `sentry auth login --scope` until it launches.
    // See "Adding a Sentry Scope" in docs/operations/security.md.
    it.each([
      [undefined, ["inspect"]],
      ["http://localhost/mcp", ["inspect"]],
      ["http://localhost/mcp?experimental=1", ["inspect"]],
      ["http://localhost/mcp/sentry?experimental=1", ["triage"]],
      ["http://localhost/mcp/sentry/backend?experimental=1", ["seer"]],
      ["http://localhost/mcp", ["triage", "project-management"]],
    ])(
      "asks Sentry for exactly SCOPES for resource %s and skills %j",
      async (resource, skills) => {
        const formData = new FormData();
        const signedState = await signState(
          {
            req: {
              oauthReqInfo: {
                clientId: "test-client",
                redirectUri: "https://example.com/callback",
                scope: ["read"],
                state: "original-state",
                resource,
              },
            },
            iat: Date.now(),
            exp: Date.now() + 10 * 60 * 1000,
          },
          testEnv.COOKIE_SECRET!,
        );
        formData.append("state", signedState);
        for (const skill of skills) {
          formData.append("skill", skill);
        }
        const response = await app.fetch(
          new Request("http://localhost/oauth/authorize", {
            method: "POST",
            body: formData,
          }),
          testEnv,
        );

        expect(response.status).toBe(302);
        const location = new URL(response.headers.get("location")!);
        expect(location.searchParams.get("scope")).toBe(
          Object.keys(SCOPES).join(" "),
        );
      },
    );

    it("uses submitted skills rather than remembered skills for redirect state", async () => {
      mockOAuthProvider.lookupClient.mockResolvedValue({
        clientId: "test-client",
        clientName: "Test Client",
        redirectUris: ["https://example.com/callback"],
        tokenEndpointAuthMethod: "client_secret_basic",
      });
      const preferenceCookie = await createSkillPreferenceCookie(
        app,
        testEnv,
        "test-client",
        ["project-management"],
      );
      const oauthReqInfo = {
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read", "write"],
        state: "original-state",
      };
      const formData = new FormData();
      const signedState = await signState(
        {
          req: { oauthReqInfo },
          iat: Date.now(),
          exp: Date.now() + 10 * 60 * 1000,
        },
        testEnv.COOKIE_SECRET!,
      );
      formData.append("state", signedState);
      formData.append("skill", "triage");

      const response = await app.fetch(
        new Request("http://localhost/oauth/authorize", {
          method: "POST",
          headers: { Cookie: preferenceCookie },
          body: formData,
        }),
        testEnv,
      );

      expect(response.status).toBe(302);
      const location = response.headers.get("location");
      const redirectUrl = new URL(location!);
      const stateParam = redirectUrl.searchParams.get("state");
      const decodedState = await verifyAndParseState(
        stateParam!,
        testEnv.COOKIE_SECRET!,
      );
      expect((decodedState.req as any).skills).toEqual(["triage"]);
    });

    it("should handle no skills selected", async () => {
      const oauthReqInfo = {
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
        state: "original-state",
      };
      const formData = new FormData();
      const signedState = await signState(
        {
          req: { oauthReqInfo },
          iat: Date.now(),
          exp: Date.now() + 10 * 60 * 1000,
        },
        testEnv.COOKIE_SECRET!,
      );
      formData.append("state", signedState);
      const request = new Request("http://localhost/oauth/authorize", {
        method: "POST",
        body: formData,
      });
      const response = await app.fetch(request, testEnv);
      expect(response.status).toBe(302);
      const location = response.headers.get("location");
      expect(location).toBeTruthy();
      const redirectUrl = new URL(location!);
      const stateParam = redirectUrl.searchParams.get("state");
      const decodedState = await verifyAndParseState(
        stateParam!,
        testEnv.COOKIE_SECRET!,
      );
      expect((decodedState.req as any).skills).toEqual([]);
    });

    it("should handle only triage skill", async () => {
      const oauthReqInfo = {
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read", "write"],
        state: "original-state",
      };
      const formData = new FormData();
      const signedState = await signState(
        {
          req: { oauthReqInfo },
          iat: Date.now(),
          exp: Date.now() + 10 * 60 * 1000,
        },
        testEnv.COOKIE_SECRET!,
      );
      formData.append("state", signedState);
      formData.append("skill", "triage");
      const request = new Request("http://localhost/oauth/authorize", {
        method: "POST",
        body: formData,
      });
      const response = await app.fetch(request, testEnv);
      expect(response.status).toBe(302);
      const location = response.headers.get("location");
      const redirectUrl = new URL(location!);
      const stateParam = redirectUrl.searchParams.get("state");
      const decodedState = await verifyAndParseState(
        stateParam!,
        testEnv.COOKIE_SECRET!,
      );
      expect((decodedState.req as any).skills).toEqual(["triage"]);
    });

    it("should include Set-Cookie header for approval", async () => {
      const oauthReqInfo = {
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
      };
      const formData = new FormData();
      const signedState = await signState(
        {
          req: { oauthReqInfo },
          iat: Date.now(),
          exp: Date.now() + 10 * 60 * 1000,
        },
        testEnv.COOKIE_SECRET!,
      );
      formData.append("state", signedState);
      const request = new Request("http://localhost/oauth/authorize", {
        method: "POST",
        body: formData,
      });
      const response = await app.fetch(request, testEnv);
      const setCookie = response.headers.get("Set-Cookie");
      expect(setCookie).toBeTruthy();
      expect(setCookie).toContain("mcp-approved-clients=");
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("Secure");
      expect(setCookie).toContain("SameSite=Lax");
    });

    it("redirects cancel to the client with access_denied", async () => {
      const oauthReqInfo = {
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
        state: "original-state",
      };
      const formData = new FormData();
      const signedState = await signState(
        {
          req: { oauthReqInfo },
          iat: Date.now(),
          exp: Date.now() + 10 * 60 * 1000,
        },
        testEnv.COOKIE_SECRET!,
      );
      formData.append("state", signedState);
      formData.append("decision", "deny");
      const request = new Request("http://localhost/oauth/authorize", {
        method: "POST",
        body: formData,
      });
      const response = await app.fetch(request, testEnv);

      expect(response.status).toBe(302);
      expect(response.headers.get("Set-Cookie")).toBeNull();
      const redirectUrl = new URL(response.headers.get("location")!);
      expect(redirectUrl.origin).toBe("https://example.com");
      expect(redirectUrl.pathname).toBe("/callback");
      expect(redirectUrl.searchParams.get("error")).toBe("access_denied");
      expect(redirectUrl.searchParams.get("state")).toBe("original-state");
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
        mockOAuthProvider.lookupClient.mockResolvedValueOnce({
          clientId: "test-client",
          clientName: "Test Client",
          redirectUris: ["https://example.com/callback"],
        });

        const request = new Request("http://localhost/oauth/authorize", {
          method: "GET",
        });
        const response = await app.fetch(request, testEnv);

        // Should proceed normally (render approval dialog)
        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html).toContain("<form");
        expect(html).not.toContain("Session scope");
      });

      it("should allow request with valid resource parameter", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp",
        });
        mockOAuthProvider.lookupClient.mockResolvedValueOnce({
          clientId: "test-client",
          clientName: "Test Client",
          redirectUris: ["https://example.com/callback"],
        });

        const request = new Request(
          "http://localhost/oauth/authorize?resource=http://localhost/mcp",
          { method: "GET" },
        );
        const response = await app.fetch(request, testEnv);

        // Should proceed normally
        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html).not.toContain("Session scope");
      });

      it("should reject request with origin-only resource parameter", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost",
        });
        mockOAuthProvider.lookupClient.mockResolvedValueOnce({
          clientId: "test-client",
          clientName: "Test Client",
          redirectUris: ["https://example.com/callback"],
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
        mockOAuthProvider.lookupClient.mockResolvedValueOnce({
          clientId: "test-client",
          clientName: "Test Client",
          redirectUris: ["https://example.com/callback"],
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
        mockOAuthProvider.lookupClient.mockResolvedValueOnce({
          clientId: "test-client",
          clientName: "Test Client",
          redirectUris: ["https://example.com/callback"],
        });

        const url = new URL("http://localhost/oauth/authorize");
        url.searchParams.set("resource", "http://localhost/mcp?experimental=1");

        const request = new Request(url, { method: "GET" });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html).not.toContain("Session scope");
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
        mockOAuthProvider.lookupClient.mockResolvedValueOnce({
          clientId: "test-client",
          clientName: "Test Client",
          redirectUris: ["https://example.com/callback"],
        });

        const url = new URL("http://localhost/oauth/authorize");
        url.searchParams.set(
          "resource",
          "http://localhost/mcp?utm_source=plugin",
        );

        const request = new Request(url, { method: "GET" });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html).toContain("<form");
        expect(html).not.toContain("invalid_target");
        expect(html).not.toContain("Session scope");
      });

      it("should allow request with organization-scoped resource parameter", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp/test-org",
        });
        mockOAuthProvider.lookupClient.mockResolvedValueOnce({
          clientId: "test-client",
          clientName: "Test Client",
          redirectUris: ["https://example.com/callback"],
        });

        const url = new URL("http://localhost/oauth/authorize");
        url.searchParams.set("resource", "http://localhost/mcp/test-org");

        const request = new Request(url, { method: "GET" });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html).toContain("Scoped to <strong>test-org</strong></p>");
      });

      it("should allow request with project-scoped resource parameter", async () => {
        mockOAuthProvider.parseAuthRequest.mockResolvedValueOnce({
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp/test-org/test-project",
        });
        mockOAuthProvider.lookupClient.mockResolvedValueOnce({
          clientId: "test-client",
          clientName: "Test Client",
          redirectUris: ["https://example.com/callback"],
        });

        const url = new URL("http://localhost/oauth/authorize");
        url.searchParams.set(
          "resource",
          "http://localhost/mcp/test-org/test-project",
        );

        const request = new Request(url, { method: "GET" });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html).toContain(
          "Scoped to <strong>test-org</strong> / <strong>test-project</strong>",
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
        const formData = new FormData();
        const signedState = await signState(
          {
            req: { oauthReqInfo },
            iat: Date.now(),
            exp: Date.now() + 10 * 60 * 1000,
          },
          testEnv.COOKIE_SECRET!,
        );
        formData.append("state", signedState);

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        // Should proceed normally (redirect to Sentry)
        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        expect(location).toContain("sentry.io");
      });

      it("should allow request with valid resource parameter", async () => {
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp",
        };
        const formData = new FormData();
        const signedState = await signState(
          {
            req: { oauthReqInfo },
            iat: Date.now(),
            exp: Date.now() + 10 * 60 * 1000,
          },
          testEnv.COOKIE_SECRET!,
        );
        formData.append("state", signedState);

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        // Should proceed normally
        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        expect(location).toContain("sentry.io");
      });

      it("should reject request with origin-only resource parameter", async () => {
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost",
        };
        const formData = new FormData();
        const signedState = await signState(
          {
            req: { oauthReqInfo },
            iat: Date.now(),
            exp: Date.now() + 10 * 60 * 1000,
          },
          testEnv.COOKIE_SECRET!,
        );
        formData.append("state", signedState);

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
        const formData = new FormData();
        const signedState = await signState(
          {
            req: { oauthReqInfo },
            iat: Date.now(),
            exp: Date.now() + 10 * 60 * 1000,
          },
          testEnv.COOKIE_SECRET!,
        );
        formData.append("state", signedState);

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        expect(location).toContain("sentry.io");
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
        const formData = new FormData();
        const signedState = await signState(
          {
            req: { oauthReqInfo },
            iat: Date.now(),
            exp: Date.now() + 10 * 60 * 1000,
          },
          testEnv.COOKIE_SECRET!,
        );
        formData.append("state", signedState);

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
        expect(location).toContain("sentry.io");
      });

      it("should allow request with organization-scoped resource parameter", async () => {
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp/test-org",
        };
        const formData = new FormData();
        const signedState = await signState(
          {
            req: { oauthReqInfo },
            iat: Date.now(),
            exp: Date.now() + 10 * 60 * 1000,
          },
          testEnv.COOKIE_SECRET!,
        );
        formData.append("state", signedState);

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        expect(location).toContain("sentry.io");
      });

      it("should allow request with project-scoped resource parameter", async () => {
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "http://localhost/mcp/test-org/test-project",
        };
        const formData = new FormData();
        const signedState = await signState(
          {
            req: { oauthReqInfo },
            iat: Date.now(),
            exp: Date.now() + 10 * 60 * 1000,
          },
          testEnv.COOKIE_SECRET!,
        );
        formData.append("state", signedState);

        const request = new Request("http://localhost/oauth/authorize", {
          method: "POST",
          body: formData,
        });
        const response = await app.fetch(request, testEnv);

        expect(response.status).toBe(302);
        const location = response.headers.get("location");
        expect(location).toContain("sentry.io");
      });

      it("should reject request with invalid resource hostname", async () => {
        const oauthReqInfo = {
          clientId: "test-client",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
          resource: "https://attacker.com/mcp",
          state: "test-state",
        };
        const formData = new FormData();
        const signedState = await signState(
          {
            req: { oauthReqInfo },
            iat: Date.now(),
            exp: Date.now() + 10 * 60 * 1000,
          },
          testEnv.COOKIE_SECRET!,
        );
        formData.append("state", signedState);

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
        const formData = new FormData();
        const signedState = await signState(
          {
            req: { oauthReqInfo },
            iat: Date.now(),
            exp: Date.now() + 10 * 60 * 1000,
          },
          testEnv.COOKIE_SECRET!,
        );
        formData.append("state", signedState);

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
        const formData = new FormData();
        const signedState = await signState(
          {
            req: { oauthReqInfo },
            iat: Date.now(),
            exp: Date.now() + 10 * 60 * 1000,
          },
          testEnv.COOKIE_SECRET!,
        );
        formData.append("state", signedState);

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
        const formData = new FormData();
        const signedState = await signState(
          {
            req: { oauthReqInfo },
            iat: Date.now(),
            exp: Date.now() + 10 * 60 * 1000,
          },
          testEnv.COOKIE_SECRET!,
        );
        formData.append("state", signedState);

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
