import { describe, expect, it } from "vitest";
import {
  findChangedExplicitFilters,
  formatRanAsWrittenNote,
} from "./explicit-filters";

const strict = (originalQuery: string, translatedQuery: string) =>
  findChangedExplicitFilters({
    originalQuery,
    translatedQuery,
    dataset: "errors",
    allowKeyRenames: false,
  });

const lenient = (originalQuery: string, translatedQuery: string) =>
  findChangedExplicitFilters({
    originalQuery,
    translatedQuery,
    dataset: "errors",
    allowKeyRenames: true,
  });

describe("findChangedExplicitFilters", () => {
  it("accepts a translation that keeps every filter", () => {
    expect(
      strict(
        "store:853 environment:prod receipts failing",
        "environment:prod store:853 message:*receipt*",
      ),
    ).toBeNull();
  });

  it("ignores quoting differences", () => {
    expect(strict("store:853", 'store:"853"')).toBeNull();
  });

  it("ignores punctuation that ends a filter in prose", () => {
    expect(
      strict(
        "Since Monday, environment:production is:unresolved, with counts",
        "environment:production is:unresolved",
      ),
    ).toBeNull();
  });

  it("leaves natural-language queries to the translation", () => {
    expect(
      strict("errors from the checkout page", "url:*checkout*"),
    ).toBeNull();
  });

  it("reports a dropped filter", () => {
    expect(strict("store:853 environment:prod", "environment:prod")).toEqual({
      filters: ["store:853"],
      or: false,
    });
  });

  it("reports a dropped negated filter", () => {
    expect(
      strict("environment:prod !server_name:web-1", "environment:prod")
        ?.filters,
    ).toEqual(["!server_name:web-1"]);
  });

  it("reports a changed value", () => {
    expect(
      lenient("issue:PROJ-1ABC level:error", "issue:PROJ-1AB level:error")
        ?.filters,
    ).toEqual(["issue:PROJ-1ABC"]);
  });

  it("reports a changed value inside parentheses", () => {
    expect(strict("store:1 checkout", "(store:2) message:*checkout*")).toEqual({
      filters: ["store:1"],
      or: false,
    });
  });

  it("reports a renamed key when renames are not allowed", () => {
    expect(
      strict(
        "terminal_id:T-100 environment:prod",
        "device:T-100 environment:prod",
      )?.filters,
    ).toEqual(["terminal_id:T-100"]);
  });

  it("accepts a related key when renames are allowed", () => {
    expect(
      lenient("http.status:500", "http.response.status_code:500"),
    ).toBeNull();
  });

  it("reports a renamed key that names something else", () => {
    expect(lenient("environment:production", "release:production")).toEqual({
      filters: ["environment:production"],
      or: false,
    });
  });

  it("counts repeated filters", () => {
    expect(strict("tag:a tag:a", "tag:a")?.filters).toEqual(["tag:a"]);
  });

  it("reports OR turned into AND", () => {
    expect(
      findChangedExplicitFilters({
        originalQuery: "is:unresolved (queue OR worker)",
        translatedQuery: "is:unresolved queue worker",
        dataset: "issues",
        allowKeyRenames: false,
      }),
    ).toEqual({ filters: [], or: true });
  });

  it("reports a filter moved out of parentheses", () => {
    expect(
      strict(
        "level:error (store:1 OR store:2)",
        "level:error store:1 OR store:2",
      ),
    ).toEqual({ filters: ["store:1", "store:2"], or: true });
  });

  it("reports a new top-level OR that makes the other filters optional", () => {
    expect(
      strict("store:853 checkout", "store:853 OR message:*checkout*"),
    ).toEqual({ filters: [], or: true });
  });

  it("accepts a new OR inside parentheses", () => {
    expect(
      strict("store:853 crashes", "store:853 (level:error OR level:fatal)"),
    ).toBeNull();
  });

  it("reports every filter for an empty translation", () => {
    expect(strict("store:853 checkout", "")).toEqual({
      filters: ["store:853"],
      or: false,
    });
  });
});

describe("formatRanAsWrittenNote", () => {
  it("names the changed filters and the translation that did not run", () => {
    expect(
      formatRanAsWrittenNote({
        query: "store:853 receipts failing",
        translatedQuery: "message:*receipt*",
        changed: { filters: ["store:853"], or: false },
      }),
    ).toBe(
      "**Note:** Ran `store:853 receipts failing` as written. Translating its natural-language words gave `message:*receipt*`, which dropped or changed `store:853`, so it did not run. Unquoted words are matched as text; to search by them, write them as `key:value` filters next to the filters you wrote.",
    );
  });

  it("says when the translation changed the OR logic", () => {
    expect(
      formatRanAsWrittenNote({
        query: "is:unresolved (queue OR worker) stuck",
        translatedQuery: "",
        changed: { filters: [], or: true },
      }),
    ).toContain("gave an empty query, which changed the OR logic");
  });
});
