import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiAuthenticationError } from "@sentry/api/client";
import { getSentryAuthChallenge } from "./auth-challenge";
import { SentryApiService } from "./client";

// Captures the error the real client throws for a 401 with this body.
async function rejectWith(body: unknown): Promise<unknown> {
  globalThis.fetch = vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    }),
  );
  const api = new SentryApiService({
    host: "sentry.io",
    accessToken: "test-token",
  });
  return await api.listOrganizations().catch((error: unknown) => error);
}

describe("getSentryAuthChallenge", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("reads Sentry's structured 401 detail", async () => {
    const error = await rejectWith({
      detail: {
        code: "sso-required",
        message: "Must login via SSO",
        extra: {
          loginUrl: "https://acme.sentry.io/auth/login/acme/",
          organizationSlug: "acme",
        },
      },
    });

    expect(getSentryAuthChallenge(error)).toEqual({
      code: "sso-required",
      message: "Must login via SSO",
      url: "https://acme.sentry.io/auth/login/acme/",
    });
  });

  it("leaves out a relative link", async () => {
    const error = await rejectWith({
      detail: {
        code: "member-disabled-over-limit",
        message: "Organization over member limit",
        extra: { next: "/organizations/acme/disabled-member/" },
      },
    });

    expect(getSentryAuthChallenge(error)).toEqual({
      code: "member-disabled-over-limit",
      message: "Organization over member limit",
    });
  });

  it("returns undefined when Sentry rejects the token itself", async () => {
    const error = await rejectWith({ detail: "Invalid token" });

    expect(error).toBeInstanceOf(ApiAuthenticationError);
    expect(getSentryAuthChallenge(error)).toBeUndefined();
  });

  it("looks through a cause wrapper", () => {
    const authError = new ApiAuthenticationError("Must login via SSO", "", {
      detail: { code: "2fa-required", message: "Enable 2FA" },
    });

    expect(
      getSentryAuthChallenge(new Error("wrapped", { cause: authError })),
    ).toEqual({ code: "2fa-required", message: "Enable 2FA" });
  });

  it("ignores codes that aren't slugs", () => {
    const authError = new ApiAuthenticationError("x", "", {
      detail: { code: "Not A Slug!" },
    });

    expect(getSentryAuthChallenge(authError)).toBeUndefined();
  });
});
