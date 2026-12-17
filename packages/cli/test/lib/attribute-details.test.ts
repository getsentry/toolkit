/**
 * Tests for fetchAttributeView: the detailed view from the details endpoint,
 * and the basic view from the attributes list.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { fetchAttributeView } from "../../src/lib/attribute-details.js";
import { DEFAULT_SENTRY_URL } from "../../src/lib/constants.js";
import { setAuthToken } from "../../src/lib/db/auth.js";
import { setOrgRegion } from "../../src/lib/db/regions.js";
import { resetAuthenticatedFetch } from "../../src/lib/sentry-client.js";
import { mockFetch, useTestConfigDir } from "../helpers.js";

useTestConfigDir("attribute-details-");

const DETAILS_PATH =
  "/api/0/organizations/test-org/trace-items/attributes/details/";
const LIST_PATH = "/api/0/organizations/test-org/trace-items/attributes/";

const DETAILS = {
  name: "http.request.method",
  attributeType: "string",
  attributeSource: { source_type: "sentry" },
  datasets: ["spans"],
  stats: { spans: { lastSeen: null, cardinality: 7 } },
  lastSeen: null,
};

function listed(name: string, source: "sentry" | "user" = "sentry") {
  return {
    key: name,
    name,
    attributeType: "string",
    attributeSource: { source_type: source },
    context: { brief: `${name} (${source})` },
  };
}

type Route = { status: number; body?: unknown };

let originalFetch: typeof globalThis.fetch;
let listRequests: URL[];
let detailsRequests: URL[];

/**
 * Route the details endpoint to `details` and each list request to
 * `lists[dataset]` (an empty list when unset).
 */
function mockRoutes(
  details: Route | ((url: URL) => Route),
  lists: Record<string, Route> = {},
) {
  globalThis.fetch = mockFetch(async (input, init) => {
    const url = new URL(new Request(input, init).url);
    const respond = ({ status, body }: Route) =>
      body === undefined
        ? new Response(null, { status })
        : Response.json(body, { status });
    if (url.pathname === DETAILS_PATH) {
      detailsRequests.push(url);
      return respond(typeof details === "function" ? details(url) : details);
    }
    if (url.pathname === LIST_PATH) {
      listRequests.push(url);
      const dataset = url.searchParams.get("dataset") ?? "";
      return respond(lists[dataset] ?? { status: 200, body: [] });
    }
    return new Response(null, { status: 500 });
  });
}

/** A 404 with an empty body: no detailed view, so the basic one is used. */
const NO_DETAILS: Route = { status: 404 };

const TYPED_KEY = "tags[http.response_status_code,number]";

const TYPED_OPTIONS = {
  attributeName: "http.response_status_code",
  attributeType: "number" as const,
  key: TYPED_KEY,
  project: "web",
};

function typedListed(source: "sentry" | "user") {
  const name = TYPED_OPTIONS.attributeName;
  return {
    key: source === "user" ? TYPED_KEY : name,
    name,
    attributeType: "number",
    attributeSource: { source_type: source },
  };
}

const OPTIONS = {
  attributeName: "http.request.method",
  attributeType: "string" as const,
  project: "web",
  statsPeriod: "14d",
};

beforeEach(() => {
  originalFetch = globalThis.fetch;
  listRequests = [];
  detailsRequests = [];
  resetAuthenticatedFetch();
  setAuthToken("test-token");
  setOrgRegion("test-org", DEFAULT_SENTRY_URL);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetAuthenticatedFetch();
});

describe("fetchAttributeView", () => {
  test("returns full details without touching the list", async () => {
    mockRoutes({ status: 200, body: DETAILS });

    const view = await fetchAttributeView("test-org", OPTIONS);

    expect(view).toEqual({ details: "full", attribute: DETAILS });
    expect(listRequests).toEqual([]);
  });

  test("falls back to the list and merges datasets for the basic view", async () => {
    mockRoutes(NO_DETAILS, {
      spans: {
        status: 200,
        body: [
          listed("http.request.method.extra"),
          listed(OPTIONS.attributeName),
        ],
      },
      logs: { status: 200, body: [listed(OPTIONS.attributeName)] },
    });

    const view = await fetchAttributeView("test-org", OPTIONS);

    expect(view).toEqual({
      details: "basic",
      attribute: {
        ...listed(OPTIONS.attributeName),
        datasets: ["spans", "logs"],
      },
    });
  });

  test("lists only the datasets asked for, with the name, type, project, and context", async () => {
    mockRoutes(NO_DETAILS);

    await fetchAttributeView("test-org", {
      ...OPTIONS,
      datasets: ["spans", "logs"],
    });

    // The lists are requested in parallel, so they can arrive in any order.
    expect(
      listRequests
        .map((url) => url.searchParams.get("dataset") ?? "")
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(["logs", "spans"]);
    for (const url of listRequests) {
      expect(url.searchParams.get("substringMatch")).toBe(
        OPTIONS.attributeName,
      );
      expect(url.searchParams.getAll("attributeType")).toEqual(["string"]);
      expect(url.searchParams.getAll("project")).toEqual(["web"]);
      expect(url.searchParams.getAll("expand")).toEqual(["context"]);
      expect(url.searchParams.get("statsPeriod")).toBe("14d");
    }
  });

  test("prefers the sentry attribute when both sources share the name", async () => {
    mockRoutes(NO_DETAILS, {
      spans: { status: 200, body: [listed(OPTIONS.attributeName, "user")] },
      logs: { status: 200, body: [listed(OPTIONS.attributeName, "sentry")] },
    });

    const view = await fetchAttributeView("test-org", OPTIONS);

    expect(view?.attribute).toEqual({
      ...listed(OPTIONS.attributeName, "sentry"),
      datasets: ["logs"],
    });
  });

  test("retries a typed key without the source for sentry attributes", async () => {
    const details = {
      ...DETAILS,
      name: "message.parameter.0",
      attributeType: "number",
      datasets: ["logs"],
    };
    mockRoutes((url) =>
      url.searchParams.has("attributeSource")
        ? { status: 404, body: { detail: "Attribute not found." } }
        : { status: 200, body: details },
    );

    const view = await fetchAttributeView("test-org", {
      ...TYPED_OPTIONS,
      attributeName: "message.parameter.0",
      key: "tags[message.parameter.0,number]",
    });

    expect(view).toEqual({
      details: "full",
      attribute: details,
      key: "tags[message.parameter.0,number]",
    });
    expect(
      detailsRequests.map((url) => url.searchParams.get("attributeSource")),
    ).toEqual(["user", null]);
  });

  test("matches a typed key on the listed key, not the sentry attribute", async () => {
    mockRoutes(NO_DETAILS, {
      spans: {
        status: 200,
        body: [typedListed("sentry"), typedListed("user")],
      },
    });

    const view = await fetchAttributeView("test-org", TYPED_OPTIONS);

    expect(view).toEqual({
      details: "basic",
      attribute: { ...typedListed("user"), datasets: ["spans"] },
    });
  });

  test("returns undefined when the list has only partial matches", async () => {
    mockRoutes(NO_DETAILS, {
      spans: { status: 200, body: [listed("http.request.method.extra")] },
    });

    await expect(
      fetchAttributeView("test-org", OPTIONS),
    ).resolves.toBeUndefined();
  });

  test("a 404 error gives undefined; other errors are thrown", async () => {
    mockRoutes({ status: 404, body: { detail: "Attribute not found." } });
    await expect(
      fetchAttributeView("test-org", OPTIONS),
    ).resolves.toBeUndefined();

    mockRoutes({ status: 403, body: { detail: "Forbidden" } });
    await expect(fetchAttributeView("test-org", OPTIONS)).rejects.toThrow(
      /403/,
    );
  });
});
