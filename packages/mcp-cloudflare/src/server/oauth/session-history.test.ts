import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";

const { metricsCount, metricsDistribution } = vi.hoisted(() => ({
  metricsCount: vi.fn(),
  metricsDistribution: vi.fn(),
}));

vi.mock("@sentry/cloudflare", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/cloudflare")>()),
  metrics: { count: metricsCount, distribution: metricsDistribution },
}));

import { grantIdFromRedirect, recordSessionStart } from "./session-history";

const kv = (env as unknown as Env).OAUTH_KV;
const DAY_MS = 24 * 60 * 60 * 1000;

function start(userId: string, grantId: string, clientFamily = "cursor") {
  return recordSessionStart({
    kv,
    userId,
    grantId,
    clientFamily,
    attributes: { "app.client.family": clientFamily },
  });
}

describe("recordSessionStart", () => {
  beforeEach(() => {
    vi.useRealTimers();
    metricsCount.mockReset();
    metricsDistribution.mockReset();
  });

  it("reports a first sign-in without a previous session", async () => {
    await start(crypto.randomUUID(), "grant-1");

    expect(metricsDistribution).not.toHaveBeenCalled();
    expect(metricsCount).toHaveBeenCalledWith("app.oauth.session_started", 1, {
      attributes: {
        "app.client.family": "cursor",
        "app.access.previous_grant": "none",
      },
    });
  });

  it("reports the age of a previous session whose grant ended", async () => {
    const userId = crypto.randomUUID();
    vi.useFakeTimers({ now: Date.parse("2026-12-01T00:00:00Z") });
    await start(userId, "grant-1");
    vi.setSystemTime(Date.parse("2026-12-01T00:00:00Z") + 3 * DAY_MS);

    await start(userId, "grant-2");

    expect(metricsDistribution).toHaveBeenCalledWith(
      "app.oauth.relogin_session_age",
      (3 * DAY_MS) / 1000,
      {
        unit: "second",
        attributes: {
          "app.client.family": "cursor",
          "app.access.previous_grant": "ended",
        },
      },
    );
  });

  it("marks a previous session whose grant is still stored as live", async () => {
    const userId = crypto.randomUUID();
    await start(userId, "grant-1");
    await kv.put(`grant:${userId}:grant-1`, "{}");

    await start(userId, "grant-2");

    expect(metricsCount).toHaveBeenLastCalledWith(
      "app.oauth.session_started",
      1,
      {
        attributes: {
          "app.client.family": "cursor",
          "app.access.previous_grant": "live",
        },
      },
    );
  });

  it("keeps client families apart", async () => {
    const userId = crypto.randomUUID();
    await start(userId, "grant-1", "cursor");

    await start(userId, "grant-2", "codex");

    expect(metricsDistribution).not.toHaveBeenCalled();
  });
});

describe("grantIdFromRedirect", () => {
  it("reads the grant ID from the authorization code", () => {
    expect(
      grantIdFromRedirect(
        "https://client.example/callback?code=user-1%3Agrant-1%3Asecret&state=x",
      ),
    ).toBe("grant-1");
  });

  it("returns undefined without a code", () => {
    expect(
      grantIdFromRedirect("https://client.example/callback?error=x"),
    ).toBeUndefined();
  });
});
