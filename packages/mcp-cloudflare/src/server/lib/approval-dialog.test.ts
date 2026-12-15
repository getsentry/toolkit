import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { sealState } from "../oauth/state";
import {
  getRememberedSkillsForClient,
  parseRedirectApproval,
  renderApprovalDialog,
  SKILL_PREFERENCES_COOKIE_NAME,
} from "./approval-dialog";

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

const TEST_ACCOUNT = { id: "123", name: "Jane Doe", email: "jane@example.com" };

const TEST_UPSTREAM = {
  access_token: "upstream-access-token",
  refresh_token: "upstream-refresh-token",
  token_type: "bearer",
  expires_in: 3600,
  expires_at: "2030-01-01T00:00:00.000Z",
  user: TEST_ACCOUNT,
  scope: "org:read",
};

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
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Test Server" },
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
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
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Test Server" },
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
      });
      const html = await response.text();

      expectSkillChecked(html, "inspect");
      expectSkillChecked(html, "seer");
      expectSkillChecked(html, "triage");
      expectSkillChecked(html, "project-management");
    });

    it("does not show per-skill tool counts", async () => {
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Test Server" },
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
      });
      const html = await response.text();

      expect(html).not.toMatch(/\d+ tools?\b/);
    });

    it("uses remembered skill defaults when provided", async () => {
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Test Server" },
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
        defaultSkills: ["triage", "project-management"],
      });
      const html = await response.text();

      expectSkillUnchecked(html, "inspect");
      expectSkillUnchecked(html, "seer");
      expectSkillChecked(html, "triage");
      expectSkillChecked(html, "project-management");
    });

    it("ignores unknown and deprecated remembered skill defaults", async () => {
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Test Server" },
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
        defaultSkills: ["docs", "unknown", "triage"],
      });
      const html = await response.text();

      expectSkillChecked(html, "triage");
      expect(html).not.toContain('value="docs"');
      expect(html).not.toContain('value="unknown"');
    });

    it("does not render deprecated skill checkboxes", async () => {
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Test Server" },
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
      });
      const html = await response.text();

      expect(html).not.toContain('value="docs"');
      expect(html).not.toContain("Deprecated legacy docs-only grant");
    });

    it("should sanitize HTML content", async () => {
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: {
          clientId: "test-client-id",
          clientName: "<script>alert('xss')</script>",
          redirectUris: ["https://example.com/callback"],
          tokenEndpointAuthMethod: "client_secret_basic",
        },
        server: { name: "Test Server" },
        state: { test: "data" },
        cookieSecret: TEST_SECRET,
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
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Sentry MCP" },
        scope: { organizationSlug: "sentry", projectSlug: null },
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
      });

      const html = await response.text();

      expect(html).toContain("<legend>Access to <code>sentry</code></legend>");
    });

    it("should render project scope summary when provided", async () => {
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Sentry MCP" },
        scope: {
          organizationSlug: "sentry",
          projectSlug: "javascript",
        },
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
      });

      const html = await response.text();

      expect(html).toContain(
        "<legend>Access to <code>sentry/javascript</code></legend>",
      );
    });

    it("shows the redirect host under the client name", async () => {
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Sentry MCP" },
        redirectUri: "http://localhost:33418/callback?x=<b>",
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
      });
      const html = await response.text();

      expect(html).toContain('<p class="client-host">localhost</p>');
      expect(html).not.toContain("33418");
    });

    it("says an unscoped session reaches all organizations", async () => {
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Sentry MCP" },
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
      });

      expect(await response.text()).toContain(
        "<legend>Access to all your organizations</legend>",
      );
    });
  });

  describe("account and switch account", () => {
    it("shows the signed-in Sentry account", async () => {
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Sentry MCP" },
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
      });
      const html = await response.text();

      expect(html).toContain('aria-label="Sentry account"');
      expect(html).toContain('<span class="account-name">Jane Doe</span>');
      expect(html).toContain(
        '<span class="account-email">jane@example.com</span>',
      );
    });

    it("falls back to the email when Sentry has no name for the user", async () => {
      const response = await renderApprovalDialog({
        account: { id: "123", name: null, email: "jane@example.com" },
        client: mockClient,
        server: { name: "Sentry MCP" },
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
      });
      const html = await response.text();

      expect(html).toContain(
        '<span class="account-name">jane@example.com</span>',
      );
      expect(html).not.toContain('class="account-email"');
    });

    it("escapes the account name", async () => {
      const response = await renderApprovalDialog({
        account: { id: "123", name: "<img src=x onerror=alert(1)>" },
        client: mockClient,
        server: { name: "Sentry MCP" },
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
      });
      const html = await response.text();

      expect(html).not.toContain("<img src=x");
      expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    });

    it("keeps Approve as the consent form's default button", async () => {
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Sentry MCP" },
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
      });
      const html = await response.text();

      // Enter submits the first submit button of a form. The switch button
      // sits outside the consent form and submits its own, so the consent
      // form's first one is Approve.
      const consentForm = html.slice(
        html.indexOf('aria-label="Authorization form"'),
        html.indexOf("</form>"),
      );
      const firstSubmit = consentForm.match(
        /<button type="submit"(?! form=)[^>]*>/,
      )?.[0];
      expect(firstSubmit).toContain('value="approve"');
      expect(consentForm).not.toContain('value="switch_account"');
      expect(html).toContain(
        'form="switch-account" name="decision" value="switch_account"',
      );
      expect(html).toContain('<form id="switch-account" method="post"');
    });

    it("parses a switch account decision without setting cookies", async () => {
      const oauthReqInfo = {
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
      };
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Sentry MCP" },
        state: { oauthReqInfo, upstream: TEST_UPSTREAM },
        cookieSecret: TEST_SECRET,
      });
      const formData = new FormData();
      formData.append("state", extractSignedState(await response.text()));
      formData.append("decision", "switch_account");

      const result = await parseRedirectApproval(
        new Request("https://example.com/oauth/authorize", {
          method: "POST",
          body: formData,
        }),
        TEST_SECRET,
      );

      expect(result.decision).toBe("switch_account");
      expect(result.skills).toEqual([]);
      expect(result.headers.get("Set-Cookie")).toBeNull();
    });

    it("rejects a form submitted without a decision", async () => {
      const now = Date.now();
      const formData = new FormData();
      formData.append(
        "state",
        await sealState(
          {
            req: {
              oauthReqInfo: {
                clientId: "test-client",
                redirectUri: "https://example.com/callback",
              },
              upstream: TEST_UPSTREAM,
            },
            iat: now,
            exp: now + 10 * 60 * 1000,
          },
          TEST_SECRET,
        ),
      );
      formData.append("skill", "inspect");

      await expect(
        parseRedirectApproval(
          new Request("https://example.com/oauth/authorize", {
            method: "POST",
            body: formData,
          }),
          TEST_SECRET,
        ),
      ).rejects.toThrow(/invalid approval decision/i);
    });

    it("does not put the upstream token in the page in readable form", async () => {
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Sentry MCP" },
        state: {
          oauthReqInfo: { clientId: "test-client" },
          upstream: TEST_UPSTREAM,
        },
        cookieSecret: TEST_SECRET,
      });
      const html = await response.text();

      expect(html).not.toContain(TEST_UPSTREAM.access_token);
      expect(html).not.toContain(btoa(TEST_UPSTREAM.access_token));
    });
  });

  describe("CSRF protection with sealed state", () => {
    it("should reject tampered state in form submission", async () => {
      const originalOauthReqInfo = {
        clientId: "legitimate-client",
        redirectUri: "https://legitimate.com/callback",
        scope: ["read"],
      };

      // Step 1: Render the approval dialog
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Sentry MCP" },
        state: { oauthReqInfo: originalOauthReqInfo },
        cookieSecret: TEST_SECRET,
      });

      const html = await response.text();

      // Extract the signed state from the HTML form
      const signedState = extractSignedState(html);

      // Step 2: Tamper with the sealed state by flipping one ciphertext byte
      const [iv, ciphertext] = signedState.split(".");
      assert(iv && ciphertext, "sealed state should be <iv>.<ciphertext>");
      const bytes = Uint8Array.from(atob(ciphertext), (char) =>
        char.charCodeAt(0),
      );
      bytes[0] = (bytes[0] ?? 0) ^ 0xff;
      const tamperedState = `${iv}.${btoa(String.fromCharCode(...bytes))}`;

      // Step 3: Try to submit the tampered form
      const formData = new FormData();
      formData.append("state", tamperedState);
      formData.append("decision", "approve");
      formData.append("skill", "inspect");

      const tamperedRequest = new Request(
        "https://example.com/oauth/authorize",
        {
          method: "POST",
          body: formData,
        },
      );

      // Should throw because authenticated decryption fails
      await expect(
        parseRedirectApproval(tamperedRequest, TEST_SECRET),
      ).rejects.toThrow(/invalid or expired/i);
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
        req: { oauthReqInfo, upstream: TEST_UPSTREAM },
        iat: now - 15 * 60 * 1000, // 15 minutes ago
        exp: now - 5 * 60 * 1000, // Expired 5 minutes ago
      };

      const expiredState = await sealState(expiredPayload, TEST_SECRET);

      // Try to submit with expired state
      const formData = new FormData();
      formData.append("state", expiredState);
      formData.append("decision", "approve");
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
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Sentry MCP" },
        state: { oauthReqInfo, upstream: TEST_UPSTREAM },
        cookieSecret: TEST_SECRET,
      });

      const html = await response.text();
      const encodedState = extractSignedState(html);

      // Step 2: Submit valid form
      const formData = new FormData();
      formData.append("state", encodedState);
      formData.append("decision", "approve");
      formData.append("skill", "inspect");
      formData.append("skill", "docs");

      const request = new Request("https://example.com/oauth/authorize", {
        method: "POST",
        body: formData,
      });

      // Should succeed with valid state
      const result = await parseRedirectApproval(request, TEST_SECRET);

      expect(result.state).toBeDefined();
      expect(result.state.oauthReqInfo).toEqual(oauthReqInfo);
      expect(result.skills).toEqual(["inspect"]);
    });

    it("should write only the skill preference cookie", async () => {
      const oauthReqInfo = {
        clientId: "test-client",
        redirectUri: "https://example.com/callback",
        scope: ["read"],
      };
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Sentry MCP" },
        state: { oauthReqInfo, upstream: TEST_UPSTREAM },
        cookieSecret: TEST_SECRET,
      });
      const html = await response.text();
      const encodedState = extractSignedState(html);

      const formData = new FormData();
      formData.append("state", encodedState);
      formData.append("decision", "approve");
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
      expect(setCookie).not.toContain("mcp-approved-clients=");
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
        const encodedState = await sealState(
          {
            req: { oauthReqInfo, upstream: TEST_UPSTREAM },
            iat: Date.now(),
            exp: Date.now() + 10 * 60 * 1000,
          },
          TEST_SECRET,
        );
        const formData = new FormData();
        formData.append("state", encodedState);
        formData.append("decision", "approve");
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
        const encodedState = await sealState(
          {
            req: {
              oauthReqInfo: {
                clientId,
                redirectUri: "https://example.com/callback",
                scope: ["read"],
              },
              upstream: TEST_UPSTREAM,
            },
            iat: Date.now(),
            exp: Date.now() + 10 * 60 * 1000,
          },
          TEST_SECRET,
        );
        const formData = new FormData();
        formData.append("state", encodedState);
        formData.append("decision", "approve");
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
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: mockClient,
        server: { name: "Sentry MCP" },
        state: { oauthReqInfo, upstream: TEST_UPSTREAM },
        cookieSecret: "secret-1",
      });

      const html = await response.text();
      const signedState = extractSignedState(html);

      // Try to verify with different secret
      const formData = new FormData();
      formData.append("state", signedState);
      formData.append("decision", "approve");
      formData.append("skill", "inspect");

      const request = new Request("https://example.com/oauth/authorize", {
        method: "POST",
        body: formData,
      });

      await expect(parseRedirectApproval(request, "secret-2")).rejects.toThrow(
        /invalid or expired/i,
      );
    });

    it("rejects signed state whose request has no redirect URI", async () => {
      const now = Date.now();
      const signedState = await sealState(
        {
          req: {
            oauthReqInfo: { clientId: "test-client", scope: ["read"] },
            upstream: TEST_UPSTREAM,
          },
          iat: now,
          exp: now + 10 * 60 * 1000,
        },
        TEST_SECRET,
      );

      const formData = new FormData();
      formData.append("state", signedState);
      formData.append("decision", "approve");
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
      const response = await renderApprovalDialog({
        account: TEST_ACCOUNT,
        client: { ...mockClient, ...clientOverrides },
        server: { name: "Sentry MCP" },
        state: { oauthReqInfo: { clientId: "test-client" } },
        cookieSecret: TEST_SECRET,
      });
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
