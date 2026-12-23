/**
 * Tests for listTraceItemAttributes (trace-items attribute key discovery)
 * and getTraceItemAttributeDetails (single-attribute details).
 *
 * Verifies URL construction, query parameter encoding (including repeated
 * array params and omission of empty filters), "has more" detection,
 * and error propagation.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  getTraceItemAttributeDetails,
  listTraceItemAttributes,
} from "../../../src/lib/api/traces.js";
import { DEFAULT_SENTRY_URL } from "../../../src/lib/constants.js";
import { setAuthToken } from "../../../src/lib/db/auth.js";
import { setOrgRegion } from "../../../src/lib/db/regions.js";
import { ApiError } from "../../../src/lib/errors.js";
import { resetAuthenticatedFetch } from "../../../src/lib/sentry-client.js";
import { mockFetch, useTestConfigDir } from "../../helpers.js";

useTestConfigDir("api-trace-item-attributes-");

const ATTRIBUTES = [
  {
    key: "span.op",
    name: "span.op",
    attributeType: "string",
    attributeSource: { source_type: "sentry" },
  },
  {
    key: "gen_ai.usage.input_tokens",
    name: "gen_ai.usage.input_tokens",
    attributeType: "number",
    attributeSource: { source_type: "user" },
  },
];

let originalFetch: typeof globalThis.fetch;
let capturedUrl: URL | undefined;

function mockOk(body: unknown, headers: Record<string, string> = {}) {
  globalThis.fetch = mockFetch(async (input, init) => {
    capturedUrl = new URL(new Request(input, init).url);
    return Response.json(body, { headers });
  });
}

beforeEach(() => {
  originalFetch = globalThis.fetch;
  capturedUrl = undefined;
  resetAuthenticatedFetch();
  setAuthToken("test-token");
  setOrgRegion("test-org", DEFAULT_SENTRY_URL);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetAuthenticatedFetch();
});

describe("listTraceItemAttributes", () => {
  test("calls the org-scoped attributes endpoint with only the dataset when no filters are set", async () => {
    mockOk(ATTRIBUTES);

    const { data } = await listTraceItemAttributes("test-org", {
      dataset: "spans",
    });

    expect(capturedUrl!.pathname).toBe(
      "/api/0/organizations/test-org/trace-items/attributes/",
    );
    expect([...capturedUrl!.searchParams.keys()]).toEqual(["dataset"]);
    expect(capturedUrl!.searchParams.get("dataset")).toBe("spans");
    expect(data).toEqual(ATTRIBUTES);
  });

  test("encodes array filters as repeated params and passes string filters through", async () => {
    mockOk([]);

    await listTraceItemAttributes("test-org", {
      dataset: "logs",
      project: [123, "backend"],
      environment: ["production"],
      attributeTypes: ["string", "number"],
    });

    const params = capturedUrl!.searchParams;
    expect(params.get("dataset")).toBe("logs");
    expect(params.getAll("project")).toEqual(["123", "backend"]);
    expect(params.getAll("environment")).toEqual(["production"]);
    expect(params.getAll("attributeType")).toEqual(["string", "number"]);
  });

  test("omits empty arrays and empty strings instead of sending blank params", async () => {
    mockOk([]);

    await listTraceItemAttributes("test-org", {
      dataset: "spans",
      project: [],
      environment: [],
      query: "",
    });

    expect([...capturedUrl!.searchParams.keys()]).toEqual(["dataset"]);
  });

  test("sends perPage as per_page", async () => {
    mockOk([]);

    await listTraceItemAttributes("test-org", {
      dataset: "spans",
      perPage: 25,
    });

    expect(capturedUrl!.searchParams.get("per_page")).toBe("25");
  });

  test("sends expand=context only when context is requested", async () => {
    mockOk([]);

    await listTraceItemAttributes("test-org", {
      dataset: "spans",
      context: true,
    });

    expect(capturedUrl!.searchParams.getAll("expand")).toEqual(["context"]);

    mockOk([]);

    await listTraceItemAttributes("test-org", {
      dataset: "spans",
      context: false,
    });

    expect(capturedUrl!.searchParams.has("expand")).toBe(false);
  });

  test("reports that more results exist when Sentry's Link header says so", async () => {
    mockOk(ATTRIBUTES, {
      Link: '<https://sentry.io/api/0/next/>; rel="next"; results="true"; cursor="0:100:0"',
    });

    const result = await listTraceItemAttributes("test-org", {
      dataset: "spans",
    });

    expect(result.nextCursor).toBeTruthy();
  });

  test("throws ApiError with dataset context on failure", async () => {
    globalThis.fetch = mockFetch(async () =>
      Response.json({ detail: "You do not have permission" }, { status: 403 }),
    );

    const promise = listTraceItemAttributes("test-org", { dataset: "logs" });

    await expect(promise).rejects.toBeInstanceOf(ApiError);
    await expect(promise).rejects.toThrow(/logs attributes/);
  });
});

const DETAILS = {
  name: "http.request.method",
  attributeType: "string",
  attributeSource: { source_type: "sentry" },
  datasets: ["spans", "logs"],
  context: { brief: "HTTP request method", isConvention: true },
  stats: {
    spans: {
      lastSeen: "2026-11-25T12:00:00+00:00",
      cardinality: 7,
      modifiedCount: 0,
    },
    logs: { lastSeen: null, cardinality: 3 },
  },
  lastSeen: "2026-11-25T12:00:00+00:00",
  changelog: [{ version: "0.1.0", prs: [42], description: "Added" }],
};

function mockStatus(status: number, body?: unknown) {
  globalThis.fetch = mockFetch(async (input, init) => {
    capturedUrl = new URL(new Request(input, init).url);
    return body === undefined
      ? new Response(null, { status })
      : Response.json(body, { status });
  });
}

describe("getTraceItemAttributeDetails", () => {
  test("calls the details endpoint with the name, type, datasets, projects, and period", async () => {
    mockOk(DETAILS);

    const details = await getTraceItemAttributeDetails("test-org", {
      attributeName: "http.request.method",
      attributeType: "string",
      datasets: ["spans", "logs"],
      project: "backend",
      statsPeriod: "14d",
    });

    expect(capturedUrl!.pathname).toBe(
      "/api/0/organizations/test-org/trace-items/attributes/details/",
    );
    const params = capturedUrl!.searchParams;
    expect(params.get("attributeName")).toBe("http.request.method");
    expect(params.get("attributeType")).toBe("string");
    expect(params.getAll("dataset")).toEqual(["spans", "logs"]);
    expect(params.getAll("project")).toEqual(["backend"]);
    expect(params.get("statsPeriod")).toBe("14d");
    expect(details).toEqual(DETAILS);
  });

  test("returns undefined for a 404 with an empty body", async () => {
    mockStatus(404);

    await expect(
      getTraceItemAttributeDetails("test-org", {
        attributeName: "a",
        attributeType: "string",
        project: "backend",
      }),
    ).resolves.toBeUndefined();
  });

  test("returns undefined for an attribute-not-found 404", async () => {
    // The endpoint only scans the first keys per dataset, so a listed
    // attribute can 404 here and the caller falls back to the list.
    mockStatus(404, { detail: "Attribute not found." });

    await expect(
      getTraceItemAttributeDetails("test-org", {
        attributeName: "missing",
        attributeType: "string",
        project: "backend",
      }),
    ).resolves.toBeUndefined();
  });

  test("throws ApiError for a failure other than a 404", async () => {
    mockStatus(403, { detail: "You do not have permission" });

    const promise = getTraceItemAttributeDetails("test-org", {
      attributeName: "a",
      attributeType: "string",
      project: "backend",
    });

    await expect(promise).rejects.toBeInstanceOf(ApiError);
    await expect(promise).rejects.toMatchObject({ status: 403 });
  });

  test("keeps the details when only the context has an unknown shape", async () => {
    mockOk({ ...DETAILS, context: { unit: "parsec" } });

    await expect(
      getTraceItemAttributeDetails("test-org", {
        attributeName: "http.request.method",
        attributeType: "string",
        project: "backend",
      }),
    ).resolves.toMatchObject({ context: undefined, stats: DETAILS.stats });
  });

  test("returns undefined for a response shape it doesn't know", async () => {
    mockOk({ name: "a" });

    await expect(
      getTraceItemAttributeDetails("test-org", {
        attributeName: "a",
        attributeType: "string",
        project: "backend",
      }),
    ).resolves.toBeUndefined();
  });
});
