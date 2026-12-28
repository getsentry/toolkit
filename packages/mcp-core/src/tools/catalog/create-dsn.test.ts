import { mswServer } from "@sentry/mcp-server-mocks";
import { http, HttpResponse } from "msw";
import { describe, it, expect } from "vitest";
import createDsn from "./create-dsn.js";
import { getServerContext } from "../../test-setup.js";

const createdKey = {
  id: 12345,
  name: "Default",
  dsn: {
    public: "https://public@example.ingest.sentry.io/12345",
    secret: "backend-only-secret",
  },
  isActive: true,
  dateCreated: "2026-07-28T00:00:00.000Z",
  browserSdkVersion: "9.0.0",
  backendOnlyField: "must-not-leak",
};

const baseParams = {
  organizationSlug: "sentry-mcp-evals",
  projectSlug: "cloudflare-mcp",
  name: "Default",
  regionUrl: null,
};

describe("create_dsn", () => {
  it("returns the created DSN as structured content", async () => {
    mswServer.use(
      http.post(
        "https://sentry.io/api/0/projects/*/*/keys/",
        async ({ request }) => {
          expect(new URL(request.url).pathname).toBe(
            "/api/0/projects/sentry-mcp-evals/cloudflare-mcp/keys/",
          );
          await expect(request.json()).resolves.toEqual({ name: "Default" });

          return HttpResponse.json(createdKey);
        },
        { once: true },
      ),
    );

    const result = await createDsn.handler(baseParams, getServerContext());

    expect(result.structuredContent).toMatchInlineSnapshot(`
      {
        "dsn": {
          "dsn": "https://public@example.ingest.sentry.io/12345",
          "id": "12345",
          "name": "Default",
        },
      }
    `);
    expect(result.structuredContent).not.toHaveProperty("isActive");
    expect(result.structuredContent.dsn).not.toHaveProperty("secret");
    expect(result.structuredContent).not.toHaveProperty("backendOnlyField");
  });

  it("returns the first result when the same idempotencyKey is retried", async () => {
    let posts = 0;
    mswServer.use(
      http.post("https://sentry.io/api/0/projects/*/*/keys/", () => {
        posts += 1;
        return HttpResponse.json({
          ...createdKey,
          id: 1000 + posts,
          name: "Production",
        });
      }),
    );

    const params = {
      ...baseParams,
      name: "Production",
      idempotencyKey: "retry-1",
    };
    const context = getServerContext({ accessToken: "token-retry" });
    const first = await createDsn.handler(params, context);
    const second = await createDsn.handler(params, context);

    expect(posts).toBe(1);
    expect(second.structuredContent).toEqual(first.structuredContent);
    expect(first.structuredContent.dsn.id).toBe("1001");
  });

  it("creates one key when the same idempotencyKey arrives twice at once", async () => {
    let posts = 0;
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    mswServer.use(
      http.post("https://sentry.io/api/0/projects/*/*/keys/", async () => {
        posts += 1;
        await held;
        return HttpResponse.json({
          ...createdKey,
          id: 2000 + posts,
          name: "Production",
        });
      }),
    );

    const params = {
      ...baseParams,
      name: "Production",
      idempotencyKey: "concurrent-1",
    };
    const context = getServerContext({ accessToken: "token-concurrent" });
    const first = createDsn.handler(params, context);
    const second = createDsn.handler(params, context);
    release?.();
    const [a, b] = await Promise.all([first, second]);

    expect(posts).toBe(1);
    expect(b.structuredContent).toEqual(a.structuredContent);
  });

  it("rejects the same idempotencyKey used with different arguments", async () => {
    let posts = 0;
    mswServer.use(
      http.post("https://sentry.io/api/0/projects/*/*/keys/", () => {
        posts += 1;
        return HttpResponse.json({
          ...createdKey,
          id: 3000 + posts,
          name: "Production",
        });
      }),
    );

    const context = getServerContext({ accessToken: "token-mismatch" });
    await createDsn.handler(
      {
        ...baseParams,
        name: "Production",
        idempotencyKey: "mismatch-1",
      },
      context,
    );

    await expect(
      createDsn.handler(
        {
          ...baseParams,
          name: "Staging",
          idempotencyKey: "mismatch-1",
        },
        context,
      ),
    ).rejects.toThrow(
      "idempotencyKey was already used with different arguments.",
    );
    expect(posts).toBe(1);
  });

  it("creates one key when identical requests without an idempotencyKey overlap", async () => {
    let posts = 0;
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    mswServer.use(
      http.post("https://sentry.io/api/0/projects/*/*/keys/", async () => {
        posts += 1;
        await held;
        return HttpResponse.json({
          ...createdKey,
          id: 4000 + posts,
          name: "Overlap",
        });
      }),
    );

    const params = { ...baseParams, name: "Overlap" };
    const context = getServerContext({ accessToken: "token-overlap" });
    const first = createDsn.handler(params, context);
    const second = createDsn.handler(params, context);
    release?.();
    const [a, b] = await Promise.all([first, second]);

    expect(posts).toBe(1);
    expect(b.structuredContent).toEqual(a.structuredContent);
  });

  it("creates another key when the same arguments are sent again without an idempotencyKey", async () => {
    let posts = 0;
    mswServer.use(
      http.post("https://sentry.io/api/0/projects/*/*/keys/", () => {
        posts += 1;
        return HttpResponse.json({
          ...createdKey,
          id: 5000 + posts,
          name: "Again",
        });
      }),
    );

    const params = { ...baseParams, name: "Again" };
    const context = getServerContext({ accessToken: "token-again" });
    const first = await createDsn.handler(params, context);
    const second = await createDsn.handler(params, context);

    expect(posts).toBe(2);
    expect(first.structuredContent.dsn.id).toBe("5001");
    expect(second.structuredContent.dsn.id).toBe("5002");
  });

  it("does not keep an idempotencyKey after the create fails", async () => {
    let posts = 0;
    mswServer.use(
      http.post("https://sentry.io/api/0/projects/*/*/keys/", () => {
        posts += 1;
        if (posts === 1) {
          return HttpResponse.json({ detail: "nope" }, { status: 500 });
        }
        return HttpResponse.json({
          ...createdKey,
          id: 6000 + posts,
          name: "Retry",
        });
      }),
    );

    const params = {
      ...baseParams,
      name: "Retry",
      idempotencyKey: "failed-1",
    };
    const context = getServerContext({ accessToken: "token-failed" });
    await expect(createDsn.handler(params, context)).rejects.toThrow();
    const result = await createDsn.handler(params, context);

    expect(posts).toBe(2);
    expect(result.structuredContent.dsn.id).toBe("6002");
  });
});
