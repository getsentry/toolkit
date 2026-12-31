import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const { customFetch, getActiveTokenHost, refreshToken } = vi.hoisted(() => ({
  customFetch: vi.fn(),
  getActiveTokenHost: vi.fn<() => string | undefined>(),
  refreshToken: vi.fn(),
}));

vi.mock("../../src/lib/custom-ca.js", () => ({ customFetch }));
vi.mock("../../src/lib/db/auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/db/auth.js")>()),
  refreshToken,
}));
vi.mock("../../src/lib/token-host.js", () => ({ getActiveTokenHost }));

import { listDocs, queryDocs } from "../../src/lib/docs-service.js";
import {
  EXIT,
  HostScopeError,
  isUserError,
  ValidationError,
} from "../../src/lib/errors.js";
import { useTestConfigDir } from "../helpers.js";

describe("queryDocs", () => {
  test("refuses a self-hosted token before calling the hosted docs service", async () => {
    customFetch.mockClear();
    refreshToken.mockClear();
    getActiveTokenHost.mockReturnValueOnce("https://sentry.example.com");

    await expect(
      queryDocs("How do I configure tracing?", {
        frameworks: [],
        languages: [],
        sentryConfigured: false,
      }),
    ).rejects.toThrow(
      expect.objectContaining({
        constructor: HostScopeError,
        message: expect.stringContaining(
          "sentry auth login --url https://sentry.io",
        ),
      }),
    );
    expect(refreshToken).not.toHaveBeenCalled();
    expect(customFetch).not.toHaveBeenCalled();
  });

  test.each([
    "https://sentry.io",
    "https://us.sentry.io",
    "https://de.sentry.io",
  ])("sends a %s token to the hosted docs service", async (tokenHost) => {
    customFetch.mockReset();
    getActiveTokenHost.mockReturnValueOnce(tokenHost);
    refreshToken.mockResolvedValue({ token: "test-token" });
    customFetch.mockResolvedValue({
      ok: true,
      status: 200,
      text: vi
        .fn()
        .mockResolvedValue(
          JSON.stringify({ answer: "Use tracesSampleRate.", sources: [] }),
        ),
    });

    await expect(
      queryDocs("How do I configure tracing?", {
        frameworks: [],
        languages: [],
        sentryConfigured: false,
      }),
    ).resolves.toEqual({ answer: "Use tracesSampleRate.", sources: [] });
    expect(customFetch).toHaveBeenCalledWith(
      "https://sentry-init-agent.getsentry.workers.dev/api/docs/query",
      expect.objectContaining({ method: "POST" }),
    );
  });

  test("rejects a malformed bearer before calling the docs service", async () => {
    customFetch.mockClear();
    refreshToken.mockResolvedValue({
      token: "synthetic-prefix\nsynthetic-secret-tail",
    });

    const error = await queryDocs("How do I configure tracing?", {
      frameworks: [],
      languages: [],
      sentryConfigured: false,
    }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      reason: "invalid",
      exitCode: EXIT.AUTH_INVALID,
    });
    expect(String(error)).not.toContain("synthetic-secret-tail");
    expect(customFetch).not.toHaveBeenCalled();
  });

  test("explains when Docs AI is unavailable in the service region", async () => {
    refreshToken.mockResolvedValue({ token: "test-token" });
    customFetch.mockResolvedValue({
      ok: false,
      status: 502,
      text: vi.fn().mockResolvedValue(
        JSON.stringify({
          code: "DOCS_MODEL_UNAVAILABLE",
          error: "Sentry Docs AI is temporarily unavailable in this region.",
        }),
      ),
    });

    await expect(
      queryDocs("How do I configure tracing?", {
        frameworks: [],
        languages: [],
        sentryConfigured: false,
      }),
    ).rejects.toMatchObject({
      exitCode: EXIT.API,
      message:
        "Sentry Docs AI is temporarily unavailable in this region. Please try again later.",
    });
  });

  test("explains when the service cannot verify a cited answer", async () => {
    refreshToken.mockResolvedValue({ token: "test-token" });
    customFetch.mockResolvedValue({
      ok: false,
      status: 502,
      text: vi.fn().mockResolvedValue(
        JSON.stringify({
          code: "DOCS_UNGROUNDED",
          error: "Sentry documentation answer could not be verified",
        }),
      ),
    });

    await expect(
      queryDocs("How do I configure tracing?", {
        frameworks: [],
        languages: [],
        sentryConfigured: false,
      }),
    ).rejects.toMatchObject({
      exitCode: EXIT.API,
      message: expect.stringContaining(
        "Could not produce a verified documentation answer.",
      ),
    });
  });

  test("treats an ungrounded answer as a user-facing failure", async () => {
    refreshToken.mockResolvedValue({ token: "test-token" });
    customFetch.mockResolvedValue({
      ok: false,
      status: 502,
      text: vi.fn().mockResolvedValue(
        JSON.stringify({
          code: "DOCS_UNGROUNDED",
          error: "Sentry documentation answer could not be verified",
        }),
      ),
    });

    const error = await queryDocs("How do I configure tracing?", {
      frameworks: [],
      languages: [],
      sentryConfigured: false,
    }).catch((caught: unknown) => caught);

    expect(isUserError(error)).toBe(true);
  });
});

describe("listDocs", () => {
  useTestConfigDir("docs-list-");

  const doctree = {
    path: "/",
    children: ["django", "celery"].map((slug) => ({
      path: `platforms/python/integrations/${slug}/`,
      frontmatter: { title: slug },
    })),
  };
  const urls = async (...args: Parameters<typeof listDocs>) =>
    (await listDocs(...args)).results.map((result) => result.url);
  const DJANGO = "https://docs.sentry.io/platforms/python/integrations/django/";
  const CELERY = "https://docs.sentry.io/platforms/python/integrations/celery/";

  beforeEach(() => {
    vi.stubEnv("SENTRY_NO_CACHE", "0");
    refreshToken.mockClear();
    customFetch.mockReset();
    customFetch.mockImplementation(async () =>
      Response.json(doctree, {
        headers: { "Cache-Control": "max-age=0, must-revalidate", ETag: '"1"' },
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("searches the public docs index without a login", async () => {
    await expect(urls("django", 8)).resolves.toEqual([DJANGO]);

    expect(refreshToken).not.toHaveBeenCalled();
    expect(customFetch).toHaveBeenCalledExactlyOnceWith(
      "https://docs.sentry.io/doctree.json",
      expect.anything(),
    );
    expect(customFetch.mock.calls[0]?.[1].headers).not.toHaveProperty(
      "Authorization",
    );
  });

  test("revalidates the cached index, and uses it offline", async () => {
    await listDocs("django", 8);

    customFetch.mockResolvedValueOnce(new Response(null, { status: 304 }));
    await expect(urls("django", 8)).resolves.toEqual([DJANGO]);
    expect(customFetch.mock.calls[1]?.[1].headers).toMatchObject({
      "if-none-match": '"1"',
    });

    customFetch.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(urls("django", 8)).resolves.toEqual([DJANGO]);
  });

  test("keeps pages that match any pattern, ignoring case", async () => {
    await expect(urls("", 8, ["/DJANGO$"])).resolves.toEqual([DJANGO]);
    await expect(urls("", 8, ["/django$", "/celery$"])).resolves.toEqual([
      CELERY,
      DJANGO,
    ]);
    await expect(urls("celery", 8, ["/django$"])).resolves.toEqual([]);
  });

  test("rejects an invalid pattern before it fetches the index", async () => {
    await expect(listDocs("", 8, ["("])).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(customFetch).not.toHaveBeenCalled();
  });

  test("reports an index it cannot fetch", async () => {
    customFetch.mockResolvedValueOnce(new Response("oops", { status: 503 }));
    await expect(listDocs("django", 8)).rejects.toMatchObject({ status: 503 });
  });
});
