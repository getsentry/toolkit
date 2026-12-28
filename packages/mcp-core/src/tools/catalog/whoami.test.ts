import { http, HttpResponse } from "msw";
import { mswServer } from "@sentry/mcp-server-mocks";
import { afterEach, describe, it, expect } from "vitest";
import whoami, { whoamiOutputSchema } from "./whoami.js";
import {
  createTestContext,
  createTestContextWithConstraints,
} from "../../test-utils/context.js";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content.js";

describe("whoami", () => {
  afterEach(() => {
    mswServer.resetHandlers();
  });

  it.each([
    ["sentry.io", "sentry.io"],
    ["us.sentry.io", "sentry.io"],
    ["de.sentry.io", "sentry.io"],
    ["example.us.sentry.io", "sentry.io"],
    ["example.my.sentry.io", "example.my.sentry.io"],
    ["sentry.example.com", "sentry.example.com"],
  ])(
    "queries %s identity through %s despite regional constraints",
    async (host, expectedHost) => {
      const requests: { url: string; authorization: string | null }[] = [];
      const user = { id: 123456, name: "Test User", email: "test@example.com" };
      const constraints = { regionUrl: "https://de.sentry.io" };
      mswServer.use(
        http.get("*", ({ request }) => {
          requests.push({
            url: request.url,
            authorization: request.headers.get("authorization"),
          });
          return HttpResponse.json(user);
        }),
      );

      const result = await whoami.handler(
        {},
        createTestContextWithConstraints(constraints, {
          sentryHost: host,
          accessToken: "test-token",
        }),
      );

      expect(requests).toEqual(
        expect.arrayContaining([
          {
            url: `https://${expectedHost}/api/0/auth/`,
            authorization: "Bearer test-token",
          },
          {
            url: `https://${expectedHost}/api/0/`,
            authorization: "Bearer test-token",
          },
        ]),
      );
      expect(requests).toHaveLength(2);
      expect(getStructuredContent(result)).toEqual({
        user: { ...user, id: String(user.id) },
        sessionConstraints: constraints,
      });
    },
  );

  it("serializes without constraints", async () => {
    mswServer.use(
      http.get("https://sentry.io/api/0/auth/", () =>
        HttpResponse.json({
          id: 123456,
          name: "Test User",
          email: "test@example.com",
          backendOnlyField: "do-not-leak",
        }),
      ),
    );

    const result = await whoami.handler(
      {},
      createTestContext({
        constraints: {},
        accessToken: "access-token",
        userId: "123456",
      }),
    );
    assertStructuredOnlyResult(result);
    const structuredContent = getStructuredContent(result);
    expect(whoami.outputSchema).toBe(whoamiOutputSchema);
    expect(whoamiOutputSchema.safeParse(structuredContent).success).toBe(true);
    expect(structuredContent).toMatchInlineSnapshot(`
      {
        "scopes": [
          "event:read",
          "org:read",
          "project:read",
        ],
        "sessionConstraints": null,
        "user": {
          "email": "test@example.com",
          "id": "123456",
          "name": "Test User",
        },
      }
    `);
  });

  it("serializes with constraints", async () => {
    const result = await whoami.handler(
      {},
      createTestContextWithConstraints(
        {
          organizationSlug: "sentry",
          projectSlug: "mcp-server",
          regionUrl: "https://us.sentry.io",
        },
        {
          accessToken: "access-token",
          userId: "123456",
        },
      ),
    );
    assertStructuredOnlyResult(result);
    const structuredContent = getStructuredContent(result);
    expect(whoamiOutputSchema.safeParse(structuredContent).success).toBe(true);
    expect(structuredContent).toMatchInlineSnapshot(`
      {
        "scopes": [
          "event:read",
          "org:read",
          "project:read",
        ],
        "sessionConstraints": {
          "organizationSlug": "sentry",
          "projectSlug": "mcp-server",
          "regionUrl": "https://us.sentry.io",
        },
        "user": {
          "email": "test@example.com",
          "id": "123456",
          "name": "Test User",
        },
      }
    `);
  });

  it("serializes with partial constraints", async () => {
    const result = await whoami.handler(
      {},
      createTestContextWithConstraints(
        {
          organizationSlug: "sentry",
        },
        {
          accessToken: "access-token",
          userId: "123456",
        },
      ),
    );
    assertStructuredOnlyResult(result);
    const structuredContent = getStructuredContent(result);
    expect(whoamiOutputSchema.safeParse(structuredContent).success).toBe(true);
    expect(structuredContent).toMatchInlineSnapshot(`
      {
        "scopes": [
          "event:read",
          "org:read",
          "project:read",
        ],
        "sessionConstraints": {
          "organizationSlug": "sentry",
        },
        "user": {
          "email": "test@example.com",
          "id": "123456",
          "name": "Test User",
        },
      }
    `);
  });

  it("explains the bare 400 Sentry returns for a token with no user", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/auth/",
        () => new HttpResponse(null, { status: 400 }),
      ),
    );

    await expect(
      whoami.handler(
        {},
        createTestContext({ constraints: {}, accessToken: "sntrys_token" }),
      ),
    ).rejects.toThrow(
      expect.objectContaining({
        name: "UserInputError",
        message: expect.stringContaining("not tied to a user"),
      }),
    );
  });

  it("omits scopes when the API root fails", async () => {
    mswServer.use(
      http.get("https://sentry.io/api/0/auth/", () =>
        HttpResponse.json({ id: 1, name: "A", email: "test@example.com" }),
      ),
      http.get(
        "https://sentry.io/api/0/",
        () => new HttpResponse(null, { status: 500 }),
      ),
    );

    const result = await whoami.handler(
      {},
      createTestContext({ constraints: {}, accessToken: "access-token" }),
    );

    const content = whoamiOutputSchema.parse(getStructuredContent(result));
    expect(content.user.email).toBe("test@example.com");
    expect(content.scopes).toBeUndefined();
  });

  it("lists every signed-in user with several logins", async () => {
    mswServer.use(
      http.get("https://sentry.io/api/0/auth/", ({ request }) => {
        const token = request.headers.get("authorization");
        return token === "Bearer b-token"
          ? HttpResponse.json({ id: 2, name: "B", email: "b@example.com" })
          : HttpResponse.json({ id: 1, name: "A", email: "a@example.com" });
      }),
    );

    const result = await whoami.handler(
      {},
      createTestContext({
        sentryHost: "sentry.io",
        credentialRouter: {
          resolve: async () => ({ id: "a", accessToken: "a-token" }),
          list: async () => [
            { id: "a", accessToken: "a-token" },
            { id: "b", accessToken: "b-token" },
          ],
        },
      }),
    );

    const content = whoamiOutputSchema.parse(getStructuredContent(result));
    expect(content.user).toEqual({
      id: "1",
      name: "A",
      email: "a@example.com",
    });
    expect(content.accounts).toEqual([
      { id: "1", name: "A", email: "a@example.com" },
      { id: "2", name: "B", email: "b@example.com" },
    ]);
  });
});
