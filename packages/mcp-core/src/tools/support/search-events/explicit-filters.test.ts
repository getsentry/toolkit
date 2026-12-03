import { describe, expect, it } from "vitest";
import {
  formatPreservedFiltersNote,
  preserveExplicitFilters,
} from "./explicit-filters";

const strict = (originalQuery: string, repairedQuery: string) =>
  preserveExplicitFilters({
    originalQuery,
    repairedQuery,
    dataset: "errors",
    allowKeyRenames: false,
  });

const lenient = (originalQuery: string, repairedQuery: string) =>
  preserveExplicitFilters({
    originalQuery,
    repairedQuery,
    dataset: "errors",
    allowKeyRenames: true,
  });

describe("preserveExplicitFilters", () => {
  it("keeps the repaired query when every filter survives", () => {
    expect(
      strict(
        "store:853 environment:prod",
        "environment:prod store:853 level:error",
      ),
    ).toEqual({
      query: "environment:prod store:853 level:error",
      restoredFilters: [],
      ranAsWritten: false,
    });
  });

  it("ignores quoting differences", () => {
    expect(strict("store:853", 'store:"853"').restoredFilters).toEqual([]);
  });

  it("ignores punctuation that ends a filter in prose", () => {
    expect(
      strict(
        "Since Monday, environment:production is:unresolved, with counts",
        "environment:production is:unresolved",
      ).restoredFilters,
    ).toEqual([]);
  });

  it("leaves natural-language queries to the repair", () => {
    expect(strict("errors from the checkout page", "url:*checkout*")).toEqual({
      query: "url:*checkout*",
      restoredFilters: [],
      ranAsWritten: false,
    });
  });

  it("puts back a dropped filter", () => {
    expect(strict("store:853 environment:prod", "environment:prod")).toEqual({
      query: "environment:prod store:853",
      restoredFilters: ["store:853"],
      ranAsWritten: false,
    });
  });

  it("puts back a dropped negated filter", () => {
    expect(
      strict("environment:prod !server_name:web-1", "environment:prod").query,
    ).toBe("environment:prod !server_name:web-1");
  });

  it("puts back a dropped timestamp filter", () => {
    expect(
      lenient(
        "level:error timestamp:>=2026-01-01T00:00:00 timestamp:<2026-01-02T00:00:00",
        "level:error",
      ).query,
    ).toBe(
      "level:error timestamp:>=2026-01-01T00:00:00 timestamp:<2026-01-02T00:00:00",
    );
  });

  it("replaces a filter whose value the repair changed", () => {
    expect(
      lenient("issue:PROJ-1ABC level:error", "issue:PROJ-1AB level:error"),
    ).toEqual({
      query: "level:error issue:PROJ-1ABC",
      restoredFilters: ["issue:PROJ-1ABC"],
      ranAsWritten: false,
    });
  });

  it("replaces a renamed key when renames are not allowed", () => {
    expect(
      strict(
        "terminal_id:T-100 environment:prod",
        "device:T-100 environment:prod",
      ),
    ).toEqual({
      query: "environment:prod terminal_id:T-100",
      restoredFilters: ["terminal_id:T-100"],
      ranAsWritten: false,
    });
  });

  it("accepts a renamed key when renames are allowed", () => {
    expect(
      lenient("http.status:500", "http.response.status_code:500")
        .restoredFilters,
    ).toEqual([]);
  });

  it("replaces a renamed key that names something else", () => {
    expect(lenient("environment:production", "release:production")).toEqual({
      query: "environment:production",
      restoredFilters: ["environment:production"],
      ranAsWritten: false,
    });
  });

  it("keeps natural-language translation around explicit filters", () => {
    expect(
      strict("store:853 receipts failing to print", "message:*receipt*").query,
    ).toBe("message:*receipt* store:853");
  });

  it("puts back each repeated filter the repair dropped", () => {
    expect(strict("tag:a tag:b", "tag:a").query).toBe("tag:a tag:b");
  });

  it("runs the query as written when the repair turned OR into AND", () => {
    expect(
      preserveExplicitFilters({
        originalQuery: "is:unresolved (queue OR worker)",
        repairedQuery: "is:unresolved queue worker",
        dataset: "issues",
        allowKeyRenames: false,
      }),
    ).toEqual({
      query: "is:unresolved (queue OR worker)",
      restoredFilters: [],
      ranAsWritten: true,
    });
  });

  it("runs the query as written when a grouped filter was dropped", () => {
    expect(
      strict("level:error (store:1 OR store:2)", "level:error OR store:2"),
    ).toEqual({
      query: "level:error (store:1 OR store:2)",
      restoredFilters: [],
      ranAsWritten: true,
    });
  });

  it("runs the query as written instead of appending a filter after OR", () => {
    expect(
      strict(
        "store:853 (environment:production OR environment:staging)",
        "environment:production OR environment:staging",
      ),
    ).toEqual({
      query: "store:853 (environment:production OR environment:staging)",
      restoredFilters: [],
      ranAsWritten: true,
    });
  });

  it("runs the query as written when the repair changed an OR operand", () => {
    expect(
      strict("level:error OR level:warning", "level:fatal OR level:warning"),
    ).toEqual({
      query: "level:error OR level:warning",
      restoredFilters: [],
      ranAsWritten: true,
    });
  });

  it("restores an empty repaired query to the explicit filters", () => {
    expect(strict("store:853", "").query).toBe("store:853");
  });
});

describe("formatPreservedFiltersNote", () => {
  it("returns null when nothing changed", () => {
    expect(
      formatPreservedFiltersNote({
        query: "store:853",
        restoredFilters: [],
        ranAsWritten: false,
      }),
    ).toBeNull();
  });

  it("names the restored filters and the query that ran", () => {
    expect(
      formatPreservedFiltersNote(
        strict("store:853 environment:prod", "environment:prod"),
      ),
    ).toBe(
      "**Note:** Kept `store:853` from the query; the query repair had dropped or changed it. Ran `environment:prod store:853`.",
    );
  });

  it("says when the query ran as written", () => {
    expect(
      formatPreservedFiltersNote(
        strict("level:error (a:1 OR a:2)", "level:error a:1 a:2"),
      ),
    ).toBe(
      "**Note:** Ran the query as written, because the query repair changed a query that uses OR or grouping. Ran `level:error (a:1 OR a:2)`.",
    );
  });
});
