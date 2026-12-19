/**
 * Organization `local` reads from the Sentry Local daemon, on a loopback
 * port any local process can listen on. The transport must send it only the
 * dummy token: never a stored or environment token, never
 * `SENTRY_CUSTOM_HEADERS`, and not after a 401 either. The worst case is
 * tested: the real token is scoped to the daemon's own origin.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getProject } from "../../../src/lib/api/projects.js";
import { _resetCustomHeadersCache } from "../../../src/lib/custom-headers.js";
import { captureEnvTokenHost } from "../../../src/lib/env-token-host.js";
import { resetLocalServerForTesting } from "../../../src/lib/local-server.js";
import { resetAuthenticatedFetch } from "../../../src/lib/sentry-client.js";
import {
  resetHostScopingState,
  useEnvSandbox,
  useTestConfigDir,
} from "../../helpers.js";

const REAL_TOKEN = "sntryu_real_token_for_this_host";

const port = 47_123;

vi.mock("../../../src/commands/local/daemon.js", () => ({
  getRunningLocalDaemon: async () => ({
    host: "127.0.0.1",
    port,
    pid: process.pid,
    token: "control-token",
    version: 1,
  }),
}));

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
  let status: number;

  beforeEach(async () => {
    seen = [];
    status = 200;
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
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
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    await resetHostScopingState();
    _resetCustomHeadersCache();
    resetLocalServerForTesting();
  });

  test("requests for organization local carry the dummy token", async () => {
    const project = await getProject("local", "web");
    expect(project.slug).toBe("web");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.get("authorization")).toBe("Bearer sentry-local");
    expect(seen[0]?.get("x-iap-token")).toBeNull();
  });

  test("a 401 never retries with a real token", async () => {
    status = 401;
    await expect(getProject("local", "web")).rejects.toThrow();
    expect(seen.length).toBeGreaterThan(0);
    for (const headers of seen) {
      expect(headers.get("authorization")).toBe("Bearer sentry-local");
    }
  });
});
