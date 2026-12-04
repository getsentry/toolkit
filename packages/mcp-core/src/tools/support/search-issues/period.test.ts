import { describe, expect, it } from "vitest";
import {
  ceilingSearchIssuesPeriod,
  extractIssueQueryWindow,
  resolveIssueSearchPeriod,
} from "./period";

const FIXED_NOW_MS = Date.parse("2026-12-04T12:00:00Z");
const ONE_DAY_SECONDS = 86_400;

describe("ceilingSearchIssuesPeriod", () => {
  it.each([
    [60, "1h"],
    [3600, "1h"],
    [3601, "24h"],
    [ONE_DAY_SECONDS, "24h"],
    [3 * ONE_DAY_SECONDS, "7d"],
    [7 * ONE_DAY_SECONDS, "7d"],
    [10 * ONE_DAY_SECONDS, "14d"],
    [30 * ONE_DAY_SECONDS, "30d"],
    [31 * ONE_DAY_SECONDS, "90d"],
    [90 * ONE_DAY_SECONDS, "90d"],
    [180 * ONE_DAY_SECONDS, "90d"],
  ] as const)("maps %s seconds to %s", (seconds, expected) => {
    expect(ceilingSearchIssuesPeriod(seconds)).toBe(expected);
  });
});

describe("extractIssueQueryWindow", () => {
  it.each([
    ["lastSeen:-90d", 90 * ONE_DAY_SECONDS, "lastSeen:-90d"],
    ["lastSeen:>-90d", 90 * ONE_DAY_SECONDS, "lastSeen:>-90d"],
    ["lastSeen:>=-60d", 60 * ONE_DAY_SECONDS, "lastSeen:>=-60d"],
    ["firstSeen:-12w", 84 * ONE_DAY_SECONDS, "firstSeen:-12w"],
    ["timestamp:-45d", 45 * ONE_DAY_SECONDS, "timestamp:-45d"],
    ["event.timestamp:-720h", 30 * ONE_DAY_SECONDS, "event.timestamp:-720h"],
    ["activeSince:-60d", 60 * ONE_DAY_SECONDS, "activeSince:-60d"],
    ["age:-45d", 45 * ONE_DAY_SECONDS, "age:-45d"],
    ["age:>45d", 45 * ONE_DAY_SECONDS, "age:>45d"],
    ["LASTSEEN:-90D", 90 * ONE_DAY_SECONDS, "LASTSEEN:-90D"],
    ['lastSeen:"-90d"', 90 * ONE_DAY_SECONDS, 'lastSeen:"-90d"'],
    ["lastSeen:+60d", 60 * ONE_DAY_SECONDS + 1, "lastSeen:+60d"],
    ["lastSeen:<-90d", 90 * ONE_DAY_SECONDS + 1, "lastSeen:<-90d"],
  ])(
    "extracts relative window from %s",
    (query, expectedSeconds, expectedToken) => {
      expect(extractIssueQueryWindow(query, FIXED_NOW_MS)).toEqual({
        seconds: expectedSeconds,
        token: expectedToken,
      });
    },
  );

  it("picks the widest filter when multiple time filters are present", () => {
    expect(
      extractIssueQueryWindow(
        "is:unresolved firstSeen:-90d lastSeen:-7d",
        FIXED_NOW_MS,
      ),
    ).toEqual({
      seconds: 90 * ONE_DAY_SECONDS,
      token: "firstSeen:-90d",
    });
  });

  it.each([
    [
      "lastSeen:>=2026-10-05T12:00:00Z",
      60 * ONE_DAY_SECONDS,
      "lastSeen:>=2026-10-05T12:00:00Z",
    ],
    [
      "event.timestamp:>=2026-10-05T12:00:00",
      60 * ONE_DAY_SECONDS,
      "event.timestamp:>=2026-10-05T12:00:00",
    ],
    [
      "firstSeen:>=2026-10-05",
      60 * ONE_DAY_SECONDS + 12 * 3600,
      "firstSeen:>=2026-10-05",
    ],
    [
      "firstSeen:>2026-10-05",
      59 * ONE_DAY_SECONDS + 12 * 3600,
      "firstSeen:>2026-10-05",
    ],
    [
      "lastSeen:<2026-09-05T12:00:00Z",
      90 * ONE_DAY_SECONDS + 1,
      "lastSeen:<2026-09-05T12:00:00Z",
    ],
  ])(
    "extracts absolute ISO-8601 window from %s",
    (query, expectedSeconds, expectedToken) => {
      expect(extractIssueQueryWindow(query, FIXED_NOW_MS)).toEqual({
        seconds: expectedSeconds,
        token: expectedToken,
      });
    },
  );

  it.each([
    "",
    "is:unresolved level:error",
    "TypeError in my-service last 90 days",
    'message:"lastSeen:-90d"',
    "release:app-90d",
    "!firstSeen:-90d",
    "lastSeen:90d",
    "lastSeen:!=2026-10-01",
    "lastSeen:>=2026-02-30",
    "lastSeen:>=2026-12-10T00:00:00Z",
  ])("returns null for non-window or invalid filter %s", (query) => {
    expect(extractIssueQueryWindow(query, FIXED_NOW_MS)).toBeNull();
  });
});

describe("resolveIssueSearchPeriod", () => {
  it("defaults to 30d when no period or query window is present", () => {
    expect(
      resolveIssueSearchPeriod({
        query: "is:unresolved",
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ period: "30d" });
  });

  it("does not shrink below default 30d when query window is shorter", () => {
    expect(
      resolveIssueSearchPeriod({
        query: "is:unresolved lastSeen:-7d",
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ period: "30d" });
  });

  it("handles exact 30d and 31d relative boundaries", () => {
    expect(
      resolveIssueSearchPeriod({
        query: "lastSeen:-30d",
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ period: "30d" });

    expect(
      resolveIssueSearchPeriod({
        query: "lastSeen:-31d",
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ period: "90d" });
  });

  it("widens omitted period to 90d for a 90d query window without warning", () => {
    expect(
      resolveIssueSearchPeriod({
        query: "error_type:TypeError my-service lastSeen:-90d",
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ period: "90d" });
  });

  it("caps omitted period at 90d and adds a note when query window exceeds 90d", () => {
    expect(
      resolveIssueSearchPeriod({
        query: "is:unresolved lastSeen:-180d",
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({
      period: "90d",
      note: "`period` capped the search at `90d` (the maximum supported window), which is shorter than `lastSeen:-180d` in `query`.",
    });
  });

  it("handles exact 90d and >90d absolute ISO-8601 boundaries", () => {
    expect(
      resolveIssueSearchPeriod({
        query: "lastSeen:>=2026-09-05T12:00:00Z",
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ period: "90d" });

    expect(
      resolveIssueSearchPeriod({
        query: "lastSeen:>=2026-09-05T11:59:59Z",
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({
      period: "90d",
      note: "`period` capped the search at `90d` (the maximum supported window), which is shorter than `lastSeen:>=2026-09-05T11:59:59Z` in `query`.",
    });
  });

  it("preserves an explicit shorter period and warns with a suggested period", () => {
    expect(
      resolveIssueSearchPeriod({
        explicitPeriod: "30d",
        query: "error_type:TypeError my-service lastSeen:-90d",
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({
      period: "30d",
      note: '`period` limited the search to issues with activity in the last `30d`, which is shorter than `lastSeen:-90d` in `query`. Pass `period: "90d"` to cover that window.',
    });
  });

  it("preserves an explicit period and explains the 90d limit when query exceeds 90d", () => {
    expect(
      resolveIssueSearchPeriod({
        explicitPeriod: "30d",
        query: "lastSeen:-120d",
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({
      period: "30d",
      note: "`period` limited the search to issues with activity in the last `30d` (`search_issues` supports up to `90d`), which is shorter than `lastSeen:-120d` in `query`.",
    });
  });

  it("rounds Seer statsPeriod up to a supported period and respects explicit period", () => {
    expect(
      resolveIssueSearchPeriod({
        query: "is:unresolved",
        seerStatsPeriod: "24h",
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ period: "24h" });

    expect(
      resolveIssueSearchPeriod({
        query: "is:unresolved",
        seerStatsPeriod: "60d",
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ period: "90d" });

    expect(
      resolveIssueSearchPeriod({
        explicitPeriod: "7d",
        query: "is:unresolved",
        seerStatsPeriod: "90d",
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({
      period: "7d",
      note: '`period` limited the search to issues with activity in the last `7d`, which is shorter than the translated `90d` window. Pass `period: "90d"` to cover that window.',
    });
  });
});
