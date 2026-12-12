import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { signState } from "../oauth/state";
import {
  clientIdAlreadyApproved,
  getRememberedSkillsForClient,
  parseRedirectApproval,
  renderApprovalDialog,
  SKILL_PREFERENCES_COOKIE_NAME,
} from "./approval-dialog";
import type { ClientProvenance } from "./client-provenance";

const { logError, logWarn } = vi.hoisted(() => ({
  logError: vi.fn(),
  logWarn: vi.fn(),
}));

vi.mock("@sentry/mcp-core/telem/logging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/mcp-core/telem/logging")>()),
  logError,
  logWarn,
}));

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

/** Returns the signed state embedded in the approval form. */
function extractSignedState(html: string): string {
  const state = html.match(/name="state" value="([^"]+)"/)?.[1];
  assert(state, "approval form should include a signed state");
  return state;
}

const LOCAL: ClientProvenance = { kind: "local" };

describe("approval-dialog", () => {
  const TEST_SECRET = "test-cookie-secret-32-chars-long";

  const mockClient = {
    clientId: "test-client-id",
    clientName: "Test Client",
    redirectUris: ["https://example.com/callback"],
    tokenEndpointAuthMethod: "client_secret_basic",
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("renderApprovalDialog", () => {
    it("renders the consent form with signed state and a cancel decision", async () => {
      const mockRequest = new Request("https://example.com/oauth/authorize", {
        method: "GET",
      });

      const response = await renderApprovalDialog(mockRequest, {
        client: mockClient,
        server: { name: "Test Server" },
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
        provenance: LOCAL,
      });
      const html = await response.text();

      // Check that state is included in the form
      expect(html).toContain('name="state"');
      expect(html).toContain('value="');
      const approveIndex = html.indexOf('name="decision" value="approve"');
      const denyIndex = html.indexOf('name="decision" value="deny"');
      expect(approveIndex).toBeGreaterThan(-1);
      expect(denyIndex).toBeGreaterThan(approveIndex);
      expect(html).not.toContain("history.back");
    });

    it("selects all approvable skills when no remembered defaults are provided", async () => {
      const response = await renderApprovalDialog(
        new Request("https://example.com/oauth/authorize"),
        {
          client: mockClient,
          server: { name: "Test Server" },
          state: { oauthReqInfo: { clientId: "test-client" } },
          cookieSecret: TEST_SECRET,
          provenance: LOCAL,
        },
      );
      const html = await response.text();

      expectSkillChecked(html, "inspect");
      expectSkillChecked(html, "seer");
      expectSkillChecked(html, "triage");
      expectSkillChecked(html, "project-management");
    });

    it("does not show per-skill tool counts", async () => {
      const response = await renderApprovalDialog(
        new Request("https://example.com/oauth/authorize"),
        {
          client: mockClient,
          server: { name: "Test Server" },
          state: { oauthReqInfo: { clientId: "test-client" } },
          cookieSecret: TEST_SECRET,
          provenance: LOCAL,
        },
      );
      const html = await response.text();

      expect(html).not.toMatch(/\d+ tools?\b/);
    });

    it("uses remembered skill defaults when provided", async () => {
      const response = await renderApprovalDialog(
        new Request("https://example.com/oauth/authorize"),
        {
          client: mockClient,
          server: { name: "Test Server" },
          state: { oauthReqInfo: { clientId: "test-client" } },
          cookieSecret: TEST_SECRET,
          provenance: LOCAL,
          defaultSkills: ["triage", "project-management"],
        },
      );
      const html = await response.text();

      expectSkillUnchecked(html, "inspect");
      expectSkillUnchecked(html, "seer");
      expectSkillChecked(html, "triage");
      expectSkillChecked(html, "project-management");
    });

    it("ignores unknown and deprecated remembered skill defaults", async () => {
      const response = await renderApprovalDialog(
        new Request("https://example.com/oauth/authorize"),
        {
          client: mockClient,
          server: { name: "Test Server" },
          state: { oauthReqInfo: { clientId: "test-client" } },
          cookieSecret: TEST_SECRET,
          provenance: LOCAL,
          defaultSkills: ["docs", "unknown", "triage"],
        },
      );
      const html = await response.text();

      expectSkillChecked(html, "triage");
      expect(html).not.toContain('value="docs"');
      expect(html).not.toContain('value="unknown"');
    });

    it("does not render deprecated skill checkboxes", async () => {
      const response = await renderApprovalDialog(
        new Request("https://example.com/oauth/authorize"),
        {
          client: mockClient,
          server: { name: "Test Server" },
          state: { oauthReqInfo: { clientId: "test-client" } },
          cookieSecret: TEST_SECRET,
          provenance: LOCAL,
        },
      );
      const html = await response.text();

      expect(html).not.toContain('value="docs"');
      expect(html).not.toContain("Deprecated legacy docs-only grant");
    });

    it("should sanitize HTML content", async () => {
      const mockRequest = new Request("https://example.com/oauth/authorize", {
        method: "GET",
      });

      const response = await renderApprovalDialog(mockRequest, {
        client: {
          clientId: "test-client-id",
          clientName: "<script>alert('xss')</script>",
          redirectUris: ["https://example.com/callback"],
          tokenEndpointAuthMethod: "client_secret_basic",
        },
        server: { name: "Test Server" },
        state: { test: "data" },
        cookieSecret: TEST_SECRET,
        provenance: LOCAL,
      });
      const html = await response.text();

      // Check that script tags in client name are escaped and no script tags are present
      expect(html).not.toContain("<script>alert('xss')</script>");
      expect(html).toContain(
        "&lt;script&gt;alert(&#039;xss&#039;)&lt;/script&gt;",
      );
      // Should not contain any script tags (JavaScript-free implementation)
      expect(html).not.toContain("<script>");
    });

    it("should render organization scope summary when provided", async () => {
      const response = await renderApprovalDialog(
        new Request("https://example.com/oauth/authorize"),
        {
          client: mockClient,
          server: { name: "Sentry MCP" },
          scope: { organizationSlug: "sentry", projectSlug: null },
          state: { oauthReqInfo: { clientId: "test-client" } },
          cookieSecret: TEST_SECRET,
          provenance: LOCAL,
        },
      );

      const html = await response.text();

      expect(html).toContain('aria-label="Session scope"');
      expect(html).toContain("Scoped to <strong>sentry</strong></p>");
    });

    it("should render project scope summary when provided", async () => {
      const response = await renderApprovalDialog(
        new Request("https://example.com/oauth/authorize"),
        {
          client: mockClient,
          server: { name: "Sentry MCP" },
          scope: {
            organizationSlug: "sentry",
            projectSlug: "javascript",
          },
          state: { oauthReqInfo: { clientId: "test-client" } },
          cookieSecret: TEST_SECRET,
          provenance: LOCAL,
        },
      );

      const html = await response.text();

      expect(html).toContain(
        "Scoped to <strong>sentry</strong> / <strong>javascript</strong>",
      );
    });
  });

  describe("client provenance", () => {
    const renderWith = async (
      provenance: ClientProvenance,
      clientOverrides: Record<string, unknown> = {},
    ) => {
      const response = await renderApprovalDialog(
        new Request("https://mcp.sentry.dev/oauth/authorize"),
        {
          client: { ...mockClient, ...clientOverrides },
          provenance,
          server: { name: "Sentry MCP" },
          state: { oauthReqInfo: { clientId: "test-client" } },
          cookieSecret: TEST_SECRET,
        },
      );
      return await response.text();
    };

    it("leads with the redirect host and quotes the name for an unverified client", async () => {
      const html = await renderWith(
        {
          kind: "unverified",
          redirectHost: "attacker.example",
          nameMentionsSentry: true,
        },
        {
          clientName: "Sentry Verification Integration",
          clientUri: "https://attacker.example",
          policyUri: "https://attacker.example/privacy",
        },
      );

      expect(html).toContain(
        "<strong>attacker.example</strong> wants to access your Sentry account",
      );
      expect(html).toContain(
        "It calls itself <strong>&ldquo;Sentry Verification Integration&rdquo;</strong>, but Sentry didn't make it.",
      );
      expect(html).not.toContain('href="https://attacker.example"');
      expect(html).not.toContain("Privacy Policy");
      expect(html).toContain('<span class="avatar">?</span>');
    });

    it("says the name is unverified when it does not mention Sentry", async () => {
      const html = await renderWith({
        kind: "unverified",
        redirectHost: "example.com",
        nameMentionsSentry: false,
      });

      expect(html).toContain("but Sentry hasn't verified that name.");
      expect(html).not.toContain("Sentry didn't make it");
    });

    it("labels a known client and keeps its name and links", async () => {
      const html = await renderWith(
        { kind: "known", name: "Claude", redirectHost: "claude.ai" },
        { clientName: "Claude", clientUri: "https://claude.ai" },
      );

      expect(html).toContain("Known app");
      expect(html).toContain("Access goes to Claude (claude.ai)");
      expect(html).toContain('<a href="https://claude.ai"');
      expect(html).not.toContain("Unverified app");
    });

    it("adds no provenance notice for a local client", async () => {
      const html = await renderWith({ kind: "local" });

      expect(html).toContain("<strong>Test Client</strong> wants to access");
      expect(html).not.toContain("Known app");
      expect(html).not.toContain("Unverified app");
    });
  });

  describe("clientIdAlreadyApproved", () => {
    it("treats an approval cookie with an empty signature as unsigned, without reporting an error", async () => {
      const payload = btoa(JSON.stringify(["test-client"]));
      const request = new Request("https://example.com/oauth/authorize", {
        headers: { Cookie: `mcp-approved-clients=.${payload}` },
      });

      await expect(
        clientIdAlreadyApproved(request, "test-client", TEST_SECRET),
      ).resolves.toBe(false);
      expect(logWarn).toHaveBeenCalledWith(
        "Signed cookie signature verification failed",
        expect.anything(),
      );
      expect(logError).not.toHaveBeenCalled();
    });
  });

  describe("CSRF protection with HMAC-signed state", () => {
    it("should reject tampered state in form submission", async () => {
      const originalOauthReqInfo = {
        clientId: "legitimate-client",
        redirectUri: "https://legitimate.com/callback",
        scope: ["read"],
      };

      // Step 1: Render the approval dialog
      const response = await renderApprovalDialog(
        new Request("https://example.com/oauth/authorize"),
        {
          client: mockClient,
          server: { name: "Sentry MCP" },
          state: { oauthReqInfo: originalOauthReqInfo },
          cookieSecret: TEST_SECRET,
          provenance: LOCAL,
        },
      );

      const html = await response.text();

      // Extract the signed state from the HTML form
      const signedState = extractSignedState(html);

      // Step 2: Tamper with the state (try to change clientId)
      const [sig, b64] = signedState.split(".");
      assert(sig && b64, "signed state should be <signature>.<payload>");
      const payload = JSON.parse(atob(b64));

      // Modify the clientId to a malicious one
      payload.req.oauthReqInfo.clientId = "evil-client";

      // Create tampered state with original signature (signature won't match)
      const tamperedState = `${sig}.${btoa(JSON.stringify(payload))}`;

      // Step 3: Try to submit the tampered form
      const formData = new FormData();
      formData.append("state", tamperedState);
      formData.append("skill", "inspect");

      const tamperedRequest = new Request(
        "https://example.com/oauth/authorize",
        {
          method: "POST",
          body: formData,
        },
      );

      // Should throw because signature verification fails
      await expect(
        parseRedirectApproval(tamperedRequest, TEST_SECRET),
      ).rejects.toThrow(/invalid signature|expired/i);
    });

    it("should reject expired state", async () => {
      const oauthReqInfo = {
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
      };

      // Create a state that's already expired (exp in the past)
      const now = Date.now();
      const expiredPayload = {
        req: { oauthReqInfo },
        iat: now - 15 * 60 * 1000, // 15 minutes ago
        exp: now - 5 * 60 * 1000, // Expired 5 minutes ago
      };

      const expiredState = await signState(expiredPayload, TEST_SECRET);

      // Try to submit with expired state
      const formData = new FormData();
      formData.append("state", expiredState);
      formData.append("skill", "inspect");

      const request = new Request("https://example.com/oauth/authorize", {
        method: "POST",
        body: formData,
      });

      await expect(parseRedirectApproval(request, TEST_SECRET)).rejects.toThrow(
        /expired/i,
      );
    });

    it("should accept valid signed state and ignore deprecated skill submissions", async () => {
      const oauthReqInfo = {
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
      };

      // Step 1: Render approval dialog to get valid signed state
      const response = await renderApprovalDialog(
        new Request("https://example.com/oauth/authorize"),
        {
          client: mockClient,
          server: { name: "Sentry MCP" },
          state: { oauthReqInfo },
          cookieSecret: TEST_SECRET,
          provenance: LOCAL,
        },
      );

      const html = await response.text();
      const encodedState = extractSignedState(html);

      // Step 2: Submit valid form
      const formData = new FormData();
      formData.append("state", encodedState);
      formData.append("skill", "inspect");
      formData.append("skill", "docs");

      const request = new Request("https://example.com/oauth/authorize", {
        method: "POST",
        headers: {
          Cookie: "mcp-approved-clients=test",
        },
        body: formData,
      });

      // Should succeed with valid state
      const result = await parseRedirectApproval(request, TEST_SECRET);

      expect(result.state).toBeDefined();
      expect(result.state.oauthReqInfo).toEqual(oauthReqInfo);
      expect(result.skills).toEqual(["inspect"]);
    });

    it("should write approval and skill preference cookies", async () => {
      const oauthReqInfo = {
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
      };
      const response = await renderApprovalDialog(
        new Request("https://example.com/oauth/authorize"),
        {
          client: mockClient,
          server: { name: "Sentry MCP" },
          state: { oauthReqInfo },
          cookieSecret: TEST_SECRET,
          provenance: LOCAL,
        },
      );
      const html = await response.text();
      const encodedState = extractSignedState(html);

      const formData = new FormData();
      formData.append("state", encodedState);
      formData.append("skill", "triage");
      formData.append("skill", "project-management");

      const result = await parseRedirectApproval(
        new Request("https://example.com/oauth/authorize", {
          method: "POST",
          body: formData,
        }),
        TEST_SECRET,
      );

      const setCookie = result.headers.get("Set-Cookie") ?? "";
      expect(setCookie).toContain("mcp-approved-clients=");
      expect(setCookie).toContain(`${SKILL_PREFERENCES_COOKIE_NAME}=`);

      const preferenceCookie = extractCookiePair(
        setCookie,
        SKILL_PREFERENCES_COOKIE_NAME,
      );
      const remembered = await getRememberedSkillsForClient(
        preferenceCookie,
        "test-client",
        TEST_SECRET,
      );
      expect(remembered).toEqual(["triage", "project-management"]);
    });

    it("should keep only the ten newest skill preference clients", async () => {
      let preferenceCookie = "";

      for (let index = 0; index < 12; index++) {
        const oauthReqInfo = {
          clientId: `client-${index}`,
          redirectUri: "https://example.com/callback",
          scope: ["read"],
        };
        // oxlint-disable-next-line no-await-in-loop -- each approval adds to the cookie the next one reads
        const encodedState = await signState(
          {
            req: { oauthReqInfo },
            iat: Date.now(),
            exp: Date.now() + 10 * 60 * 1000,
          },
          TEST_SECRET,
        );
        const formData = new FormData();
        formData.append("state", encodedState);
        formData.append("skill", "triage");

        // oxlint-disable-next-line no-await-in-loop -- each approval adds to the cookie the next one reads
        const result = await parseRedirectApproval(
          new Request("https://example.com/oauth/authorize", {
            method: "POST",
            headers: preferenceCookie ? { Cookie: preferenceCookie } : {},
            body: formData,
          }),
          TEST_SECRET,
        );
        preferenceCookie = extractCookiePair(
          result.headers.get("Set-Cookie") ?? "",
          SKILL_PREFERENCES_COOKIE_NAME,
        );
      }

      expect(
        await getRememberedSkillsForClient(
          preferenceCookie,
          "client-0",
          TEST_SECRET,
        ),
      ).toBeUndefined();
      expect(
        await getRememberedSkillsForClient(
          preferenceCookie,
          "client-1",
          TEST_SECRET,
        ),
      ).toBeUndefined();
      expect(
        await getRememberedSkillsForClient(
          preferenceCookie,
          "client-2",
          TEST_SECRET,
        ),
      ).toEqual(["triage"]);
      expect(
        await getRememberedSkillsForClient(
          preferenceCookie,
          "client-11",
          TEST_SECRET,
        ),
      ).toEqual(["triage"]);
    });

    it("should refresh an existing skill preference client as newest", async () => {
      let preferenceCookie = "";

      for (const clientId of [
        "client-0",
        "client-1",
        "client-2",
        "client-3",
        "client-4",
        "client-5",
        "client-6",
        "client-7",
        "client-8",
        "client-9",
        "client-0",
        "client-10",
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- each approval adds to the cookie the next one reads
        const encodedState = await signState(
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
          TEST_SECRET,
        );
        const formData = new FormData();
        formData.append("state", encodedState);
        formData.append("skill", "triage");

        // oxlint-disable-next-line no-await-in-loop -- each approval adds to the cookie the next one reads
        const result = await parseRedirectApproval(
          new Request("https://example.com/oauth/authorize", {
            method: "POST",
            headers: preferenceCookie ? { Cookie: preferenceCookie } : {},
            body: formData,
          }),
          TEST_SECRET,
        );
        preferenceCookie = extractCookiePair(
          result.headers.get("Set-Cookie") ?? "",
          SKILL_PREFERENCES_COOKIE_NAME,
        );
      }

      expect(
        await getRememberedSkillsForClient(
          preferenceCookie,
          "client-0",
          TEST_SECRET,
        ),
      ).toEqual(["triage"]);
      expect(
        await getRememberedSkillsForClient(
          preferenceCookie,
          "client-1",
          TEST_SECRET,
        ),
      ).toBeUndefined();
    });

    it("should reject state with wrong secret", async () => {
      const oauthReqInfo = {
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
      };

      // Sign with one secret
      const response = await renderApprovalDialog(
        new Request("https://example.com/oauth/authorize"),
        {
          client: mockClient,
          server: { name: "Sentry MCP" },
          state: { oauthReqInfo },
          cookieSecret: "secret-1",
          provenance: LOCAL,
        },
      );

      const html = await response.text();
      const signedState = extractSignedState(html);

      // Try to verify with different secret
      const formData = new FormData();
      formData.append("state", signedState);
      formData.append("skill", "inspect");

      const request = new Request("https://example.com/oauth/authorize", {
        method: "POST",
        body: formData,
      });

      await expect(parseRedirectApproval(request, "secret-2")).rejects.toThrow(
        /invalid signature/i,
      );
    });

    it("rejects signed state whose request has no redirect URI", async () => {
      const now = Date.now();
      const signedState = await signState(
        {
          req: { oauthReqInfo: { clientId: "test-client", scope: ["read"] } },
          iat: now,
          exp: now + 10 * 60 * 1000,
        },
        TEST_SECRET,
      );

      const formData = new FormData();
      formData.append("state", signedState);
      formData.append("skill", "inspect");

      const request = new Request("https://example.com/oauth/authorize", {
        method: "POST",
        body: formData,
      });

      await expect(parseRedirectApproval(request, TEST_SECRET)).rejects.toThrow(
        /could not extract clientId/i,
      );
    });
  });

  describe("XSS prevention for URI fields", () => {
    const renderDialog = async (clientOverrides: Record<string, unknown>) => {
      const response = await renderApprovalDialog(
        new Request("https://example.com/oauth/authorize"),
        {
          client: { ...mockClient, ...clientOverrides },
          server: { name: "Sentry MCP" },
          state: { oauthReqInfo: { clientId: "test-client" } },
          cookieSecret: TEST_SECRET,
          provenance: LOCAL,
        },
      );
      return await response.text();
    };

    it("should strip javascript: clientUri and render name as plain text", async () => {
      const html = await renderDialog({
        clientUri: "javascript:alert(document.domain)",
      });

      expect(html).not.toContain('href="javascript:');
      expect(html).toContain("Test Client");
      // Name should NOT be wrapped in an anchor tag
      expect(html).not.toMatch(/<a [^>]*>Test Client<\/a>/);
    });

    it("should strip javascript: policyUri and omit policy link", async () => {
      const html = await renderDialog({
        policyUri: "javascript:alert(1)",
      });

      expect(html).not.toContain('href="javascript:');
      expect(html).not.toContain("Privacy Policy");
    });

    it("should strip javascript: tosUri and omit ToS link", async () => {
      const html = await renderDialog({
        tosUri: "javascript:alert(1)",
      });

      expect(html).not.toContain('href="javascript:');
      expect(html).not.toContain("Terms of Service");
    });

    it("should strip data: URI from clientUri", async () => {
      const html = await renderDialog({
        clientUri: "data:text/html,<script>alert(1)</script>",
      });

      expect(html).not.toContain('href="data:');
    });

    it("should render valid https clientUri as a link", async () => {
      const html = await renderDialog({
        clientUri: "https://github.com/getsentry/sentry-mcp",
      });

      expect(html).toContain('href="https://github.com/getsentry/sentry-mcp"');
      expect(html).toContain("Test Client</a>");
    });

    it("should render valid https policyUri and tosUri as links", async () => {
      const html = await renderDialog({
        policyUri: "https://example.com/privacy",
        tosUri: "https://example.com/tos",
      });

      expect(html).toContain('href="https://example.com/privacy"');
      expect(html).toContain("Privacy Policy");
      expect(html).toContain('href="https://example.com/tos"');
      expect(html).toContain("Terms of Service");
    });
  });
});
