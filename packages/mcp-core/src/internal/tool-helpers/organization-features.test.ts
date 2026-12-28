import { mswServer, organizationFixture } from "@sentry/mcp-server-mocks";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { SentryApiService } from "../../api-client";
import { getOrganizationFeatures } from "./organization-features";

const ORGANIZATION_URL =
  "https://sentry.io/api/0/organizations/sentry-mcp-evals/";

function lookUpFeatures() {
  return getOrganizationFeatures({
    apiService: new SentryApiService({ accessToken: "test-token" }),
    organizationSlug: "sentry-mcp-evals",
    loggerScope: ["test"],
  });
}

afterEach(() => {
  mswServer.resetHandlers();
});

describe("getOrganizationFeatures", () => {
  it("asks Sentry for the feature flags and returns them", async () => {
    mswServer.use(
      http.get(ORGANIZATION_URL, ({ request }) => {
        const query = new URL(request.url).searchParams;
        expect(query.get("include_feature_flags")).toBe("1");
        return HttpResponse.json({
          ...organizationFixture,
          features: ["universal-inbox"],
        });
      }),
    );

    await expect(lookUpFeatures()).resolves.toEqual(["universal-inbox"]);
  });

  it("returns null when Sentry leaves the features out", async () => {
    mswServer.use(
      http.get(ORGANIZATION_URL, () => HttpResponse.json(organizationFixture)),
    );

    await expect(lookUpFeatures()).resolves.toBeNull();
  });

  it("returns null instead of throwing when the lookup fails", async () => {
    mswServer.use(
      http.get(ORGANIZATION_URL, () =>
        HttpResponse.json(
          { detail: "You do not have permission to perform this action." },
          { status: 403 },
        ),
      ),
    );

    await expect(lookUpFeatures()).resolves.toBeNull();
  });
});
