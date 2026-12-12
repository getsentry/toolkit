import { mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { describe, expect, it, vi } from "vitest";
import {
  type EventsValidationResult,
  SentryApiService,
} from "../../../api-client";
import * as logging from "../../../telem/logging";
import {
  collectUnknownAttributeNames,
  getUnknownAttributeHints,
  rankAttributeSuggestions,
} from "./unknown-attributes";

const ATTRIBUTES_URL =
  "https://sentry.io/api/0/organizations/test-org/trace-items/attributes/";

function unknownQueryFields(...names: string[]): EventsValidationResult {
  return {
    valid: false,
    projects: [],
    dataset: [],
    environment: [],
    field: [],
    query: {
      valid: false,
      error: "Unknown attribute",
      fields: names.map((name) => ({
        name,
        valid: false,
        error: "Unknown attribute",
      })),
    },
    orderby: [],
  };
}

describe("collectUnknownAttributeNames", () => {
  it("collects unknown names from the query, fields, and sort once each", () => {
    const validation: EventsValidationResult = {
      ...unknownQueryFields("request_id"),
      field: [
        { name: "request_id", valid: false, error: "Unknown attribute" },
        { name: "severity", valid: true, type: "string" },
      ],
      orderby: [
        { name: "-duration_ms", valid: false, error: "Unknown attribute" },
        { name: "count()", valid: false, error: "Not a valid function" },
      ],
    };

    expect(collectUnknownAttributeNames(validation)).toEqual([
      "request_id",
      "duration_ms",
    ]);
  });
});

describe("rankAttributeSuggestions", () => {
  it("puts the same name with other separators or another type first", () => {
    expect(
      rankAttributeSuggestions("request_id", [
        "http.request.method",
        "request.id",
        "tags[request_id,number]",
        "user.id",
      ]),
    ).toEqual(["request.id", "tags[request_id,number]", "http.request.method"]);
  });

  it("matches camelCase names and leaves unrelated keys out", () => {
    expect(
      rankAttributeSuggestions("orderId", ["order_id", "observer.id", "id"]),
    ).toEqual(["order_id"]);
  });

  it("maps log level to severity", () => {
    expect(rankAttributeSuggestions("level", [])).toEqual(["severity"]);
  });

  it("matches a filter negated with a dash to the attribute", () => {
    expect(
      rankAttributeSuggestions("-message", ["message", "log.body"]),
    ).toEqual(["message"]);
  });
});

describe("getUnknownAttributeHints", () => {
  const session = {
    experimentalMode: false,
    availableToolNames: new Set(["search_logs", "search_attributes"]),
    directToolNames: new Set(["search_logs", "search_attributes"]),
  };

  it("explains dash negation", async () => {
    mswServer.use(
      http.get(ATTRIBUTES_URL, () =>
        HttpResponse.json([
          {
            key: "message",
            name: "message",
            attributeType: "string",
            attributeSource: { source_type: "sentry" },
          },
        ]),
      ),
    );

    const hints = await getUnknownAttributeHints({
      apiService: new SentryApiService({ accessToken: "test-token" }),
      organizationSlug: "test-org",
      timeParams: { statsPeriod: "24h" },
      validation: unknownQueryFields("-message"),
      session,
    });

    expect(hints).toEqual([
      "No logs in the searched projects and time range have `-message`. Closest attributes that do: `message`.",
      "Sentry search negates a filter with `!`, not `-`: write `!message:foo`.",
      "Use the Sentry tool `search_attributes` with `dataset: logs` and the same project and period to find the exact key, including custom attributes. Then retry with that key.",
    ]);
  });

  it("searches camelCase names by their longest part", async () => {
    const substringMatches: (string | null)[] = [];
    mswServer.use(
      http.get(ATTRIBUTES_URL, ({ request }) => {
        substringMatches.push(
          new URL(request.url).searchParams.get("substringMatch"),
        );
        return HttpResponse.json([
          {
            key: "checkout.order_id",
            name: "checkout.order_id",
            attributeType: "string",
            attributeSource: { source_type: "user" },
          },
        ]);
      }),
    );

    const hints = await getUnknownAttributeHints({
      apiService: new SentryApiService({ accessToken: "test-token" }),
      organizationSlug: "test-org",
      timeParams: { statsPeriod: "24h" },
      validation: unknownQueryFields("checkoutOrderId"),
      session,
    });

    expect(substringMatches).toEqual(["checkout"]);
    expect(hints[0]).toBe(
      "No logs in the searched projects and time range have `checkoutOrderId`. Closest attributes that do: `checkout.order_id`.",
    );
  });

  it("does not read a descending sort as negation", async () => {
    mswServer.use(http.get(ATTRIBUTES_URL, () => HttpResponse.json([])));

    const hints = await getUnknownAttributeHints({
      apiService: new SentryApiService({ accessToken: "test-token" }),
      organizationSlug: "test-org",
      timeParams: { statsPeriod: "24h" },
      validation: {
        ...unknownQueryFields(),
        orderby: [
          { name: "-custom_attr", valid: false, error: "Unknown attribute" },
        ],
      },
      session,
    });

    expect(hints).toEqual([
      "Use the Sentry tool `search_attributes` with `dataset: logs` and the same project and period to find the exact key, including custom attributes. Then retry with that key.",
    ]);
  });

  it("still points to search_attributes when the lookup fails", async () => {
    const logIssue = vi.spyOn(logging, "logIssue").mockReturnValue(undefined);
    mswServer.use(
      http.get(ATTRIBUTES_URL, () =>
        HttpResponse.json({ detail: "Internal Error" }, { status: 500 }),
      ),
    );

    const hints = await getUnknownAttributeHints({
      apiService: new SentryApiService({ accessToken: "test-token" }),
      organizationSlug: "test-org",
      timeParams: { statsPeriod: "24h" },
      validation: unknownQueryFields("checkout.step"),
      session,
    });

    expect(hints).toEqual([
      "Use the Sentry tool `search_attributes` with `dataset: logs` and the same project and period to find the exact key, including custom attributes. Then retry with that key.",
    ]);
    expect(logIssue).toHaveBeenCalledOnce();
    logIssue.mockRestore();
  });

  it("adds nothing when no attribute is unknown", async () => {
    const hints = await getUnknownAttributeHints({
      apiService: new SentryApiService({ accessToken: "test-token" }),
      organizationSlug: "test-org",
      timeParams: { statsPeriod: "24h" },
      validation: { ...unknownQueryFields(), valid: false },
      session,
    });

    expect(hints).toEqual([]);
  });
});
