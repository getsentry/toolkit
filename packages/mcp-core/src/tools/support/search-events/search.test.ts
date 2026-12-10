import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  buildDatasetSearchInputSchema,
  buildSearchEventsInputSchema,
} from "./search";

describe.each([
  ["dataset search tools", buildDatasetSearchInputSchema],
  ["search_events", buildSearchEventsInputSchema],
])("fields input of %s", (_name, buildInputSchema) => {
  const { fields } = buildInputSchema();

  it.each([
    ["title, project", ["title", "project"]],
    ["count()", ["count()"]],
    [
      "transaction,count_if(span.duration,greater,100),p95(span.duration)",
      [
        "transaction",
        "count_if(span.duration,greater,100)",
        "p95(span.duration)",
      ],
    ],
    ["tags[foo,number],id", ["tags[foo,number]", "id"]],
    [
      'count_if(message,equals,"a),b"),title',
      ['count_if(message,equals,"a),b")', "title"],
    ],
    ["", null],
  ])("splits the string %j into columns", (input, expected) => {
    expect(fields.parse(input)).toEqual(expected);
  });

  it("keeps arrays, null and omitted values as they are", () => {
    expect(fields.parse(["title", "count_if(a,b)"])).toEqual([
      "title",
      "count_if(a,b)",
    ]);
    expect(fields.parse(null)).toBeNull();
    expect(z.object({ fields }).parse({})).toEqual({});
  });

  it("rejects a JSON-encoded array instead of splitting it", () => {
    expect(fields.safeParse('["title","project"]').success).toBe(false);
  });
});
