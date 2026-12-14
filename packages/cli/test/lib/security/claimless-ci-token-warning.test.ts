/**
 * The CI warning for an env token without a `sntrys_` URL claim that goes
 * to a self-hosted server (`maybeWarnClaimlessCiToken`). Such a token
 * follows `SENTRY_HOST`/`SENTRY_URL`, which a CI step can inject; the
 * warning points to org auth tokens and never blocks the request.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { resetAuthHintState } from "../../../src/lib/auth-hint.js";
import { isCi } from "../../../src/lib/ci.js";
import {
  mintSntrysToken,
  resetHostScopingState,
  useEnvSandbox,
} from "../../helpers.js";

/** Every CI marker the runner itself sets, plus `CI` for the tests to set. */
const CI_KEYS = [
  "CI",
  ...Object.keys(process.env).filter((key) =>
    isCi({ [key]: process.env[key] }),
  ),
];

const SELF_HOSTED = "https://sentry.example.com";
const WARNING = "without a server URL of its own";

describe("claimless env token warning in CI", () => {
  useEnvSandbox([
    "SENTRY_AUTH_TOKEN",
    "SENTRY_TOKEN",
    "SENTRY_HOST",
    "SENTRY_URL",
    "SENTRY_FORCE_ENV_TOKEN",
    ...CI_KEYS,
  ]);

  let fetchCalls: number;
  let originalFetch: typeof globalThis.fetch;
  let stderr: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    await resetHostScopingState();
    resetAuthHintState();
    const { resetAuthTokenCache, resetAuthRowCache } =
      await import("../../../src/lib/db/auth.js");
    const { clearResponseCache } =
      await import("../../../src/lib/response-cache.js");
    resetAuthTokenCache();
    resetAuthRowCache();
    await clearResponseCache();

    fetchCalls = 0;
    originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return new Response("{}", { status: 200 });
    };
    stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  afterEach(async () => {
    stderr.mockRestore();
    globalThis.fetch = originalFetch;
    await resetHostScopingState();
  });

  /** Send two requests to `host` with the env as set by the test. */
  async function requestTwice(host: string): Promise<string> {
    const { captureEnvTokenHost } =
      await import("../../../src/lib/env-token-host.js");
    captureEnvTokenHost();
    const { apiRequestToRegion } =
      await import("../../../src/lib/api/infrastructure.js");
    await apiRequestToRegion(host, "/organizations/", { method: "GET" });
    await apiRequestToRegion(host, "/organizations/?cursor=1", {
      method: "GET",
    });
    return stderr.mock.calls.map((call: unknown[]) => String(call[0])).join("");
  }

  function countWarnings(text: string): number {
    return text.split(WARNING).length - 1;
  }

  test("warns once for an opaque token sent to a self-hosted server", async () => {
    process.env["CI"] = "true";
    process.env["SENTRY_AUTH_TOKEN"] = "opaque-user-token";
    process.env["SENTRY_URL"] = SELF_HOSTED;

    const text = await requestTwice(SELF_HOSTED);

    expect(fetchCalls).toBe(2);
    expect(countWarnings(text)).toBe(1);
    expect(text).toContain("SENTRY_AUTH_TOKEN");
    expect(text).toContain(SELF_HOSTED);
    expect(text).toContain("token create");
  });

  test("stays quiet outside CI", async () => {
    process.env["SENTRY_AUTH_TOKEN"] = "opaque-user-token";
    process.env["SENTRY_URL"] = SELF_HOSTED;

    const text = await requestTwice(SELF_HOSTED);

    expect(fetchCalls).toBe(2);
    expect(countWarnings(text)).toBe(0);
  });

  test("stays quiet for an org auth token with a URL claim", async () => {
    process.env["CI"] = "true";
    process.env["SENTRY_AUTH_TOKEN"] = mintSntrysToken({
      iat: 1_700_000_000,
      url: SELF_HOSTED,
      org: "example-org",
    });

    const text = await requestTwice(SELF_HOSTED);

    expect(fetchCalls).toBe(2);
    expect(countWarnings(text)).toBe(0);
  });

  test("stays quiet for an opaque token sent to sentry.io", async () => {
    process.env["CI"] = "true";
    process.env["SENTRY_AUTH_TOKEN"] = "opaque-user-token";

    const text = await requestTwice("https://us.sentry.io");

    expect(fetchCalls).toBe(2);
    expect(countWarnings(text)).toBe(0);
  });
});
