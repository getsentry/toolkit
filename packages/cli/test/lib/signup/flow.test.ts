import { createChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/scrypt";
import { afterEach, describe, expect, test, vi } from "vitest";
import { getAuthConfig } from "../../../src/lib/db/auth.js";
import { ApiError, ConfigError } from "../../../src/lib/errors.js";
import {
  finishSignup,
  getSignupHost,
  SignupCodeError,
  startSignup,
} from "../../../src/lib/signup/flow.js";
import { resetLoginTrustAnchorForTesting } from "../../../src/lib/token-host.js";
import { useEnvSandbox, useTestConfigDir } from "../../helpers.js";

useTestConfigDir("signup-");
useEnvSandbox([
  "SENTRY_URL",
  "SENTRY_HOST",
  "SENTRY_AUTH_TOKEN",
  "SENTRY_TOKEN",
]);

const host = "https://sentry.example.com";
const details = {
  email: "jane@example.com",
  name: "Jane",
  organizationName: "Acme",
  region: "us",
};
const setupCode = `sntryc_${Buffer.from(JSON.stringify({ url: host })).toString("base64")}_${"a".repeat(43)}`;

afterEach(() => {
  resetLoginTrustAnchorForTesting();
  vi.unstubAllGlobals();
});

/** Stub fetch with one response per call and return the recorded requests. */
function stubFetch(...responses: Response[]) {
  const fetchMock =
    vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  for (const response of responses) {
    fetchMock.mockResolvedValueOnce(response);
  }
  vi.stubGlobal("fetch", fetchMock);
  return () =>
    fetchMock.mock.calls.map(([url, init]) => ({
      url,
      body: typeof init.body === "string" ? init.body : "",
    }));
}

describe("getSignupHost", () => {
  test("signs up on sentry.io by default", () => {
    expect(getSignupHost()).toBe("https://sentry.io");
  });

  test("signs up on sentry.io when configured for a sentry.io region", () => {
    process.env["SENTRY_URL"] = "https://de.sentry.io";
    expect(getSignupHost()).toBe("https://sentry.io");
  });

  test("refuses when configured for another instance", () => {
    process.env["SENTRY_URL"] = "https://sentry.example.com";
    expect(() => getSignupHost()).toThrow(ConfigError);
  });
});

describe("startSignup", () => {
  test("solves the challenge and signs up without a password", async () => {
    const challenge = await createChallenge({
      algorithm: "SCRYPT",
      cost: 1024,
      memoryCost: 8,
      keyLength: 32,
      counter: 2,
      deriveKey,
      hmacSignatureSecret: "secret",
    });
    const requests = stubFetch(
      Response.json(challenge),
      Response.json({ pendingVerification: true, verificationId: "vid" }),
    );

    expect(await startSignup(host, details)).toBe("vid");

    const [challengeRequest, signupRequest] = requests();
    expect(challengeRequest?.url).toBe(`${host}/api/0/signup/challenge/`);
    expect(signupRequest?.url).toBe(`${host}/api/0/signup/`);
    const body = JSON.parse(signupRequest?.body ?? "");
    expect(body).toMatchObject({
      email: "jane@example.com",
      organizationName: "Acme",
      dataStorageLocation: "us",
      iAgree: true,
      subscribe: false,
      verificationMethod: "code",
    });
    expect(body).not.toHaveProperty("password");
    expect(JSON.parse(body.proofOfWork.challenge)).toEqual(challenge);
  });

  test("explains when Sentry hasn't turned on CLI signup", async () => {
    stubFetch(new Response("", { status: 404 }));

    await expect(startSignup(host, details)).rejects.toThrow(
      "isn't available yet",
    );
  });
});

describe("finishSignup", () => {
  test("logs in with the setup code and reports the password email", async () => {
    const requests = stubFetch(
      Response.json({
        nextUrl: "/",
        setupCode,
        passwordSetupEmailSent: true,
        passwordSetupExpiresAt: "2030-01-04T00:00:00+00:00",
      }),
      Response.json({
        access_token: "access-token",
        refresh_token: "refresh-token",
        token_type: "bearer",
        expires_in: 3600,
        user: { id: "1", name: "Jane", email: "jane@example.com" },
      }),
    );

    const result = await finishSignup(host, "vid", " abcd1234 ");

    expect(result).toMatchObject({
      passwordSetupEmailSent: true,
      passwordSetupExpiresAt: "2030-01-04T00:00:00+00:00",
      user: { email: "jane@example.com" },
    });
    expect(getAuthConfig()?.token).toBe("access-token");
    const verifyBody = JSON.parse(requests()[0]?.body ?? "");
    expect(verifyBody).toMatchObject({
      verificationId: "vid",
      code: "abcd1234",
    });
    expect(verifyBody.clientId).toEqual(expect.any(String));
    expect(verifyBody.scopes).toContain("project:read");
  });

  test("says when a rejected code expires", async () => {
    stubFetch(
      Response.json(
        { detail: "That code is invalid or has expired." },
        { status: 400 },
      ),
    );

    const error = await finishSignup(host, "vid", "nope").catch((e) => e);

    expect(error).toBeInstanceOf(SignupCodeError);
    expect(error.message).toContain("Codes expire 2 hours");
  });

  test("passes a rejected client through as an API error", async () => {
    stubFetch(
      Response.json({ clientId: ["Unknown client."] }, { status: 400 }),
    );

    const error = await finishSignup(host, "vid", "abcd1234").catch((e) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).not.toBeInstanceOf(SignupCodeError);
    expect(error.message).toBe("clientId: Unknown client.");
  });
});
