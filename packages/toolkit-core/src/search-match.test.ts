import { describe, expect, it } from "vitest";
import {
  matchSearch,
  parseMatchQuery,
  type SearchFieldValue,
  findComparison,
  hasFilterOn,
  takeFilterValues,
} from "./search-match.js";
import { SearchQueryError } from "./search-query.js";

const NOW = Date.parse("2026-01-02T12:00:00Z");

const span: Record<string, SearchFieldValue> = {
  transaction: "GET /api/users",
  "span.op": "http.server",
  "span.duration": 250,
  "http.response.status_code": 500,
  is_transaction: true,
  timestamp: NOW - 30 * 60_000,
  message: "GET /api/users",
  empty: "",
};

const types = {
  boolean: ["is_transaction"],
  duration: ["span.duration"],
  numeric: ["http.response.status_code"],
  date: ["timestamp"],
};

function matches(query: string): boolean {
  return matchSearch(parseMatchQuery(query, types), (key) => span[key], {
    now: NOW,
  });
}

describe("matchSearch", () => {
  it.each([
    ["", true],
    ["transaction:GET*", true],
    ['transaction:"GET /api/users"', true],
    ["transaction:get*", false],
    ["!transaction:GET*", false],
    ["!missing:x", true],
    ["missing:x", false],
    ["span.op:[db,http.server]", true],
    ["span.op:[db,cache]", false],
    ["has:span.op", true],
    ["!has:span.op", false],
    ["has:empty", false],
    ["span.duration:>200ms", true],
    ["span.duration:>1s", false],
    ["span.duration:<=0.25s", true],
    ["http.response.status_code:>=500", true],
    ["http.response.status_code:[404,500]", true],
    ["is_transaction:true", true],
    ["is_transaction:false", false],
    ["timestamp:-1h", true],
    ["timestamp:-10m", false],
    ["timestamp:+10m", true],
    ["timestamp:>2026-01-02T00:00:00Z", true],
    ["timestamp:2026-01-02", true],
    ["timestamp:2026-01-01", false],
    ["users", true],
    ["api users", true],
    ['"api/users"', true],
    ['"GET /api"', true],
    ['"api\\"users"', false],
    ['"api', false],
    ["orders", false],
    ["span.op:db OR transaction:GET*", true],
    ["span.op:db OR transaction:POST*", false],
    ["span.op:http.server (span.op:db OR is_transaction:true)", true],
  ])("%s → %s", (query, expected) => {
    expect(matches(query)).toBe(expected);
  });

  it("reads adversarial free text in linear time", () => {
    const started = performance.now();
    expect(matches(`"${'\\"!'.repeat(20_000)}`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("refuses filters it can't evaluate", () => {
    expect(() => parseMatchQuery("count():>1")).toThrow(SearchQueryError);
    expect(() => parseMatchQuery("is:unresolved")).toThrow(SearchQueryError);
    expect(() => parseMatchQuery("a:b (")).toThrow(SearchQueryError);
  });
});

describe("matchSearch with several values", () => {
  it.each([
    ["project:web", true],
    ["project:id-1", true],
    ["project:[api,web]", true],
    ["project:api", false],
    ["!project:web", false],
    ["!project:api", true],
    ["has:project", true],
  ])("%s → %s", (query, expected) => {
    expect(matchSearch(parseMatchQuery(query), () => ["web", "id-1"])).toBe(
      expected,
    );
  });
});

describe("findComparison", () => {
  it.each([
    ["severity:>=warn", "severity:>=warn"],
    ["a:1 (b:2 OR !severity:<error)", "!severity:<error"],
    ["severity:warn", undefined],
    ["severity:!=warn", "severity:!=warn"],
    ['severity:">=warn"', undefined],
    ["severity:[warn,error] other:>warn", undefined],
  ])("%s", (query, expected) => {
    expect(findComparison(parseMatchQuery(query), "severity")).toBe(expected);
  });
});

describe("hasFilterOn", () => {
  it.each([
    ["project:web", true],
    ["!project:web", true],
    ["a:b (c:d OR (project:web))", true],
    ["a:b OR project:web", true],
    ["a:project (c:d)", false],
  ])("%s → %s", (query, expected) => {
    expect(hasFilterOn(parseMatchQuery(query), "project")).toBe(expected);
  });
});

describe("takeFilterValues", () => {
  it("removes top-level positive filters on the key", () => {
    const { values, rest } = takeFilterValues(
      parseMatchQuery("project:web span.op:db project:[api,worker]"),
      "project",
    );
    expect(values).toEqual(["web", "api", "worker"]);
    expect(
      rest
        .map((token) => token.text)
        .join("")
        .trim(),
    ).toBe("span.op:db");
  });

  it("keeps negated filters and queries with OR", () => {
    expect(
      takeFilterValues(parseMatchQuery("!project:web"), "project").values,
    ).toEqual([]);
    expect(
      takeFilterValues(parseMatchQuery("project:web OR a:b"), "project").values,
    ).toEqual([]);
  });
});
