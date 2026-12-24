/**
 * Organization `@local` reads from the Sentry Local daemon, on a loopback
 * port any local process can listen on. The transport must send it only the
 * dummy token: never a stored or environment token, never
 * `SENTRY_CUSTOM_HEADERS`, and not after a 401 either. The worst case is
 * tested: the real token is scoped to the daemon's own origin.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { getProject } from "../../../src/lib/api/projects.js";
import { _resetCustomHeadersCache } from "../../../src/lib/custom-headers.js";
import { captureEnvTokenHost } from "../../../src/lib/env-token-host.js";
import {
  resetLocalServerForTesting,
  setLocalServerLocator,
} from "../../../src/lib/local-server.js";
import { resetAuthenticatedFetch } from "../../../src/lib/sentry-client.js";
import {
  resetHostScopingState,
  useEnvSandbox,
  useTestConfigDir,
} from "../../helpers.js";

const REAL_TOKEN = "sntryu_real_token_for_this_host";

const port = 47_123;

describe("Sentry Local gets only the dummy token", () => {
  useTestConfigDir("local-server-token-");
  useEnvSandbox([
    "SENTRY_AUTH_TOKEN",
    "SENTRY_TOKEN",
    "SENTRY_HOST",
    "SENTRY_URL",
    "SENTRY_CUSTOM_HEADERS",
  ]);

  const originalFetch = globalThis.fetch;
  let seen: Headers[];
  let origins: string[];
  let status: number;

  beforeEach(async () => {
    seen = [];
    origins = [];
    status = 200;
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      origins.push(
        new URL(input instanceof Request ? input.url : String(input)).origin,
      );
      seen.push(
        new Headers(
          init?.headers ??
            (input instanceof Request ? input.headers : undefined),
        ),
      );
      return Response.json(
        status === 200
          ? { id: "s1", slug: "web", name: "web", platform: null }
          : { detail: "nope" },
        { status },
      );
    };

    // The real token is scoped to the daemon's own origin.
    process.env["SENTRY_AUTH_TOKEN"] = REAL_TOKEN;
    process.env["SENTRY_URL"] = `http://127.0.0.1:${port}`;
    process.env["SENTRY_CUSTOM_HEADERS"] = "X-IAP-Token: secret";
    await resetHostScopingState();
    captureEnvTokenHost();
    _resetCustomHeadersCache();
    resetAuthenticatedFetch();
    resetLocalServerForTesting();
    setLocalServerLocator(async () => `http://127.0.0.1:${port}`);
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    await resetHostScopingState();
    _resetCustomHeadersCache();
    resetLocalServerForTesting();
  });

  test("requests for organization @local carry the dummy token", async () => {
    const project = await getProject("@local", "web");
    expect(project.slug).toBe("web");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.get("authorization")).toBe("Bearer sentry-local");
    expect(seen[0]?.get("x-iap-token")).toBeNull();
  });

  test("a real organization named local gets the real token, not the dummy", async () => {
    const server = "https://sentry.example.com";
    process.env["SENTRY_URL"] = server;
    await resetHostScopingState();
    captureEnvTokenHost();
    resetAuthenticatedFetch();

    await getProject("@local", "web");
    await getProject("local", "web");
    expect(origins[0]).toBe(`http://127.0.0.1:${port}`);
    expect(origins.slice(1).length).toBeGreaterThan(0);
    for (const [index, origin] of origins.entries()) {
      const local = index === 0;
      expect(origin).toBe(local ? `http://127.0.0.1:${port}` : server);
      expect(seen[index]?.get("authorization")).toBe(
        `Bearer ${local ? "sentry-local" : REAL_TOKEN}`,
      );
      expect(seen[index]?.get("x-iap-token")).toBe(local ? null : "secret");
    }
  });

  test("a 401 never retries with a real token", async () => {
    status = 401;
    await expect(getProject("@local", "web")).rejects.toThrow();
    expect(seen.length).toBeGreaterThan(0);
    for (const headers of seen) {
      expect(headers.get("authorization")).toBe("Bearer sentry-local");
    }
  });
});
