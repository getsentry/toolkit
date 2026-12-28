import { describe, expect, it } from "vitest";
import type {
  TraceItemAttribute,
  TraceItemAttributeDetails,
} from "../../../api-client";
import { buildFindResult, buildListResult } from "./format";

function attribute(
  key: string,
  overrides: Partial<TraceItemAttribute> = {},
): TraceItemAttribute {
  return {
    key,
    name: key,
    type: "string",
    attributeSource: { source_type: "user" },
    ...overrides,
  };
}

describe("buildFindResult", () => {
  it("maps the best match's details and leaves the missing ones empty", () => {
    expect(
      buildFindResult({
        dataset: "logs",
        period: "14d",
        query: "log level",
        totalAttributes: 12,
        matches: {
          best: attribute("log.legacy_level", {
            attributeSource: { source_type: "sentry" },
            secondaryAliases: ["level"],
            context: { isDeprecated: true },
          }),
          candidates: [],
          reason: null,
        },
        bestMatchAttributeDetails: undefined,
        canEditAttributes: false,
      }),
    ).toMatchObject({
      resultType: "matches",
      best: {
        key: "log.legacy_level",
        type: "string",
        source: "sentry",
        description: null,
        examples: [],
        aliases: ["level"],
        deprecated: true,
        isInOtel: null,
        hasCustomDescription: null,
        replacementKey: null,
        changelog: [],
        lastSeen: null,
        datasets: [],
        unit: null,
      },
      attributes: [],
      notes: ["Use a key with `search_logs` to query its values."],
    });
  });

  it("fills in what only the details have, and takes their context", () => {
    const details: TraceItemAttributeDetails = {
      // The endpoint can resolve a span key to its stored `sentry.` name.
      name: "sentry.http.route",
      attributeType: "string",
      attributeSource: { source_type: "user" },
      datasets: ["spans"],
      context: { brief: "The matched route.", isInOtel: true, isCustom: true },
      stats: { spans: { lastSeen: null, cardinality: 4, modifiedCount: 0 } },
      lastSeen: "2026-11-30T10:00:00+00:00",
      changelog: [{ version: "0.2.0", prs: [123] }],
    };

    const output = buildFindResult({
      dataset: "spans",
      period: "14d",
      query: "route",
      totalAttributes: 5,
      matches: {
        best: attribute("http.route", {
          attributeSource: { source_type: "sentry" },
          context: { brief: "Stale description." },
        }),
        candidates: [attribute("app.route")],
        reason: null,
      },
      bestMatchAttributeDetails: details,
      canEditAttributes: false,
    });

    expect(output.best).toMatchObject({
      key: "http.route",
      name: "http.route",
      // The attribute's own source wins over the details'.
      source: "sentry",
      description: "The matched route.",
      isInOtel: true,
      hasCustomDescription: true,
      changelog: [{ version: "0.2.0", prs: [123] }],
      lastSeen: "2026-11-30T10:00:00+00:00",
    });
    // Candidates leave out the fields only the best match gets.
    expect(output.attributes[0]).toEqual({
      key: "app.route",
      name: "app.route",
      type: "string",
      description: null,
      examples: [],
      aliases: [],
      deprecated: false,
      replacementKey: null,
      source: "user",
    });
  });

  describe("attributes that share a name", () => {
    const orderIdString = attribute("custom.order_id");
    const orderIdNumber = attribute("tags[custom.order_id,number]", {
      name: "custom.order_id",
      type: "number",
    });
    const orderIdNote =
      "`custom.order_id` names 2 separate attributes: `custom.order_id` (string), `tags[custom.order_id,number]` (number).";
    const askUserNote =
      "Before using `update_attribute` or `delete_attribute_context` on attributes that share a name, don't pick one yourself: unless the request says which, ask the user.";

    function findNotes(
      matches: Parameters<typeof buildFindResult>[0]["matches"],
      canEditAttributes = true,
    ) {
      return buildFindResult({
        dataset: "spans",
        period: "14d",
        query: "custom.order_id",
        totalAttributes: 30,
        matches,
        bestMatchAttributeDetails: undefined,
        canEditAttributes,
      }).notes;
    }

    it("tells the agent to ask when candidates share a name", () => {
      expect(
        findNotes({
          candidates: [
            orderIdString,
            orderIdNumber,
            attribute("custom.order_total", { type: "number" }),
          ],
          reason: null,
        }),
      ).toEqual([
        orderIdNote,
        askUserNote,
        "Use a key with `search_traces` to query its values.",
      ]);
    });

    it("leaves out the editing advice when the edit tools are unavailable", () => {
      expect(
        findNotes(
          { candidates: [orderIdString, orderIdNumber], reason: null },
          false,
        ),
      ).toEqual([
        orderIdNote,
        "Use a key with `search_traces` to query its values.",
      ]);
    });

    it("counts the best match when a candidate shares its name", () => {
      expect(
        findNotes({
          best: orderIdString,
          candidates: [orderIdNumber],
          reason: null,
        }),
      ).toContain(orderIdNote);
    });

    it("lists every attribute with the name, once per name", () => {
      expect(
        findNotes({
          candidates: [
            orderIdString,
            orderIdNumber,
            attribute("tags[custom.order_id,boolean]", {
              name: "custom.order_id",
              type: "boolean",
            }),
            attribute("custom.tier"),
            attribute("tags[custom.tier,number]", {
              name: "custom.tier",
              type: "number",
            }),
          ],
          reason: null,
        }),
      ).toEqual([
        "`custom.order_id` names 3 separate attributes: `custom.order_id` (string), `tags[custom.order_id,number]` (number), `tags[custom.order_id,boolean]` (boolean).",
        "`custom.tier` names 2 separate attributes: `custom.tier` (string), `tags[custom.tier,number]` (number).",
        askUserNote,
        "Use a key with `search_traces` to query its values.",
      ]);
    });

    it("adds no note when every name is different", () => {
      expect(
        findNotes({
          best: orderIdString,
          candidates: [attribute("custom.order_total", { type: "number" })],
          reason: null,
        }),
      ).toEqual(["Use a key with `search_traces` to query its values."]);
    });
  });

  it("says when nothing was seen, rather than that nothing matched", () => {
    const output = buildFindResult({
      dataset: "spans",
      period: "24h",
      query: "payment provider",
      totalAttributes: 0,
      matches: { candidates: [], reason: null },
      bestMatchAttributeDetails: undefined,
      canEditAttributes: false,
    });

    expect(output.notes).toEqual([
      "No span attributes were seen in the last 24h.",
      "Try a longer `period` or a different `dataset`.",
    ]);
  });
});

describe("buildListResult", () => {
  it("keeps whole descriptions and example types", () => {
    const output = buildListResult({
      dataset: "spans",
      period: "14d",
      query: null,
      limit: 50,
      attributes: [
        attribute("app.note", {
          context: { brief: "First line\nsecond | part", examples: ["a|b"] },
        }),
        attribute("app.long", { context: { brief: "x".repeat(300) } }),
        attribute("app.retries", {
          type: "number",
          context: { examples: [3, 0] },
        }),
      ],
    });

    const byKey = new Map(output.attributes.map((a) => [a.key, a]));
    expect(byKey.get("app.long")?.description).toBe("x".repeat(300));
    // Line breaks are flattened
    expect(byKey.get("app.note")).toMatchObject({
      description: "First line second | part",
      examples: ["a|b"],
    });
    expect(byKey.get("app.retries")?.examples).toEqual([3, 0]);
  });

  it("puts the fallback note first, even when nothing was seen", () => {
    const output = buildListResult({
      dataset: "metrics",
      period: "7d",
      query: "retries",
      limit: 50,
      attributes: [],
      fallbackNote: "The AI provider couldn't match `query` right now.",
    });

    expect(output).toMatchObject({
      resultType: "list",
      query: "retries",
      presentationHint: null,
      notes: [
        "The AI provider couldn't match `query` right now.",
        "No metric attributes were seen in the last 7d.",
        "Try a longer `period` or a different `dataset`.",
      ],
    });
  });
});
