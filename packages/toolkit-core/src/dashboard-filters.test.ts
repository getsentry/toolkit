import { describe, expect, it } from "vitest";
import {
  applyDashboardFilters,
  listDashboardFilterConditions,
  readDashboardFilters,
} from "./dashboard-filters.js";

function globalFilter(dataset: string, value: string) {
  return { dataset, tag: { key: "tag", name: "tag" }, value };
}

describe("readDashboardFilters", () => {
  it("reads release and global filters", () => {
    expect(
      readDashboardFilters({
        release: ["1.0"],
        releaseId: ["7"],
        globalFilter: [
          {
            dataset: "spans",
            tag: { key: "browser.name" },
            value: "browser.name:[Chrome]",
          },
        ],
      }),
    ).toEqual({
      releases: ["1.0"],
      releaseIds: ["7"],
      globalFilters: [
        {
          dataset: "spans",
          tagKey: "browser.name",
          value: "browser.name:[Chrome]",
        },
      ],
    });
  });

  it.each([undefined, null, {}, { release: "1.0", globalFilter: [null, "x"] }])(
    "reads no filters from %j",
    (filters) => {
      expect(readDashboardFilters(filters)).toEqual({
        releases: [],
        releaseIds: [],
        globalFilters: [],
      });
    },
  );
});

describe("applyDashboardFilters", () => {
  it("keeps the query when no filter applies", () => {
    const filters = readDashboardFilters({
      globalFilter: [globalFilter("logs", "severity:error")],
    });

    expect(applyDashboardFilters("a:1 OR b:2", filters, "spans")).toBe(
      "a:1 OR b:2",
    );
    expect(applyDashboardFilters(undefined, filters, "spans")).toBe("");
  });

  it("applies releases to every widget type", () => {
    const one = readDashboardFilters({ release: ["latest"] });
    const several = readDashboardFilters({ release: ["web@1.0", "web@1.1"] });

    expect(applyDashboardFilters("", one, "error-events")).toBe(
      'release:"latest"',
    );
    expect(applyDashboardFilters("", several, "spans")).toBe(
      'release:["web@1.0","web@1.1"]',
    );
  });

  it("combines the filters of the widget's dataset with its whole query", () => {
    const filters = readDashboardFilters({
      release: ["1.0"],
      globalFilter: [
        globalFilter("spans", "browser.name:[Chrome]"),
        globalFilter("error-events", "level:error"),
        globalFilter("spans", "!user.geo:US"),
      ],
    });

    expect(applyDashboardFilters("op:db OR op:http", filters, "spans")).toBe(
      '(op:db OR op:http) release:"1.0" browser.name:[Chrome] !user.geo:US',
    );
  });
});

describe("listDashboardFilterConditions", () => {
  it("leaves out global filters without a value or dataset", () => {
    const filters = readDashboardFilters({
      globalFilter: [globalFilter("spans", ""), { value: "a:1" }],
    });

    expect(listDashboardFilterConditions(filters)).toEqual([]);
  });
});
