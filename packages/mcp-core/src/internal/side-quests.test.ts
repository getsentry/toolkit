import { getActiveSpan, metrics } from "@sentry/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryTipHistory } from "../test-utils/tip-history";
import {
  type SideQuestCandidate,
  type TipHistory,
  buildSideQuests,
  formatSideQuests,
  periodToSeconds,
} from "./side-quests";

vi.mock("@sentry/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sentry/core")>();
  return {
    ...actual,
    getActiveSpan: vi.fn(),
    metrics: { ...actual.metrics, count: vi.fn() },
  };
});

const session = {
  experimentalMode: false,
  availableToolNames: new Set(["get_issue_details", "search_events"]),
  directToolNames: new Set(["get_issue_details", "search_events"]),
};

function detector(candidate: SideQuestCandidate | null) {
  return () => candidate;
}

const HOUR_MS = 3_600_000;
const weekly: SideQuestCandidate = {
  rank: 2,
  id: "weekly",
  tip: "Weekly.",
  repeat: { every: "7d" },
};

describe("buildSideQuests", () => {
  it("ranks the quests, keeps detector order for ties, and caps them", async () => {
    const quests = await buildSideQuests(
      null,
      [
        detector({ rank: 10, id: "late", tip: "Late." }),
        detector({ rank: 0, id: "first", tip: "First." }),
        detector(null),
        detector({ rank: 5, id: "tie_a", tip: "Tie A." }),
        detector({ rank: 5, id: "tie_b", tip: "Tie B." }),
      ],
      session,
    );

    expect(quests?.map(({ id }) => id)).toEqual(["first", "tie_a", "tie_b"]);
  });

  it("returns undefined when no detector finds anything", async () => {
    expect(
      await buildSideQuests(null, [detector(null)], session),
    ).toBeUndefined();
  });

  it("keeps only the calls the session can make, up to two", async () => {
    const [quest] =
      (await buildSideQuests(
        null,
        [
          detector({
            rank: 0,
            id: "calls",
            tip: "Tip.",
            next: [
              { tool: "update_project", args: { slug: "web" } },
              { tool: "search_events", args: { query: "a" } },
              { tool: "get_issue_details", args: { issueId: "WEB-1" } },
              { tool: "search_events", args: { query: "b" } },
            ],
          }),
          detector({
            rank: 1,
            id: "unavailable",
            tip: "Tip.",
            next: [{ tool: "update_project", args: {} }],
          }),
        ],
        session,
      )) ?? [];

    expect(quest?.next).toEqual([
      { tool: "search_events", args: { query: "a" } },
      { tool: "get_issue_details", args: { issueId: "WEB-1" } },
    ]);
  });

  it("names the target tool when the session reaches it through execute_sentry_tool", async () => {
    const quests = await buildSideQuests(
      null,
      [
        detector({
          rank: 0,
          id: "catalog",
          tip: "Tip.",
          next: [{ tool: "update_project", args: {} }],
        }),
      ],
      {
        experimentalMode: false,
        availableToolNames: new Set(["update_project", "execute_sentry_tool"]),
        directToolNames: new Set(["execute_sentry_tool"]),
      },
    );

    expect(quests?.[0]?.next).toEqual([{ tool: "update_project", args: {} }]);
  });

  it("omits empty fields", async () => {
    const quests = await buildSideQuests(
      null,
      [
        detector({
          rank: 0,
          id: "bare",
          tip: "Tip.",
          next: [{ tool: "update_project", args: {} }],
          docs: "",
          details: [],
        }),
      ],
      session,
    );

    expect(quests).toEqual([{ id: "bare", tip: "Tip." }]);
  });

  it("caps details at three lines", async () => {
    const quests = await buildSideQuests(
      null,
      [
        detector({
          rank: 0,
          id: "details",
          tip: "Tip.",
          details: ["a", "b", "c", "d"],
        }),
      ],
      session,
    );

    expect(quests?.[0]?.details).toEqual(["a", "b", "c"]);
  });
});

describe("side quest telemetry", () => {
  const setAttributes = vi.fn();

  beforeEach(() => {
    setAttributes.mockClear();
    vi.mocked(metrics.count).mockClear();
    vi.mocked(getActiveSpan).mockReturnValue({
      setAttributes,
    } as unknown as ReturnType<typeof getActiveSpan>);
  });

  it("marks each detected quest as shown or capped, with the counts", async () => {
    await buildSideQuests(
      null,
      [
        detector({ rank: 10, id: "late", tip: "Late." }),
        detector({ rank: 0, id: "first", tip: "First." }),
        detector(null),
        detector({ rank: 5, id: "second", tip: "Second." }),
      ],
      session,
      2,
    );

    expect(setAttributes).toHaveBeenCalledOnce();
    expect(setAttributes).toHaveBeenCalledWith({
      "app.side_quests.detected": 3,
      "app.side_quests.shown": 2,
      "app.side_quest.first": "shown",
      "app.side_quest.second": "shown",
      "app.side_quest.late": "capped",
    });
  });

  it("counts each shown quest, not the capped ones", async () => {
    await buildSideQuests(
      null,
      [
        detector({ rank: 0, id: "first", tip: "First." }),
        detector({ rank: 1, id: "capped", tip: "Capped." }),
      ],
      session,
      1,
    );

    expect(vi.mocked(metrics.count).mock.calls).toEqual([
      ["app.side_quest.shown", 1, { attributes: { "side_quest.id": "first" } }],
    ]);
  });

  it("counts a held-out quest with the shown ones, without touching the history", async () => {
    const seen = vi.fn(async () => new Set<string>());
    const record = vi.fn(async () => {});
    const quests = await buildSideQuests(
      null,
      [
        detector({ rank: 0, id: "first", tip: "First." }),
        detector({
          rank: 1,
          id: "control",
          tip: "Control.",
          repeat: { every: "30d" },
          heldOut: true,
        }),
      ],
      { ...session, tipHistory: { seen, record } },
    );

    expect(quests?.map(({ id }) => id)).toEqual(["first"]);
    expect(setAttributes).toHaveBeenCalledWith({
      "app.side_quests.detected": 2,
      "app.side_quests.shown": 1,
      "app.side_quest.first": "shown",
      "app.side_quest.control": "held_out",
    });
    expect(vi.mocked(metrics.count).mock.calls).toContainEqual([
      "app.side_quest.held_out",
      1,
      { attributes: { "side_quest.id": "control" } },
    ]);
    expect(seen).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it("records the projects a shown or held-out quest is about", async () => {
    await buildSideQuests(
      null,
      [
        detector({
          rank: 0,
          id: "first",
          tip: "First.",
          projectIds: ["1", "2"],
        }),
        detector({
          rank: 1,
          id: "control",
          tip: "Control.",
          heldOut: true,
          projectIds: ["3"],
        }),
      ],
      session,
    );

    expect(setAttributes).toHaveBeenCalledWith(
      expect.objectContaining({
        "app.side_quest.first.project_ids": "1,2",
        "app.side_quest.control.project_ids": "3",
      }),
    );
    expect(vi.mocked(metrics.count).mock.calls).toEqual(
      expect.arrayContaining([
        [
          "app.side_quest.shown",
          1,
          {
            attributes: {
              "side_quest.id": "first",
              "side_quest.project_ids": "1,2",
            },
          },
        ],
        [
          "app.side_quest.held_out",
          1,
          {
            attributes: {
              "side_quest.id": "control",
              "side_quest.project_ids": "3",
            },
          },
        ],
      ]),
    );
  });

  it("doesn't record a repeat quest the cap cut", async () => {
    const { history } = createMemoryTipHistory();
    const record = vi.spyOn(history, "record");
    await buildSideQuests(
      null,
      [
        detector({ rank: 0, id: "a", tip: "A." }),
        detector({ rank: 1, id: "b", tip: "B." }),
        detector({ rank: 2, id: "c", tip: "C." }),
        detector({
          rank: 3,
          id: "late",
          tip: "Late.",
          repeat: { every: "30d" },
        }),
      ],
      { ...session, tipHistory: history },
    );

    expect(setAttributes).toHaveBeenCalledWith(
      expect.objectContaining({ "app.side_quest.late": "capped" }),
    );
    expect(record).not.toHaveBeenCalled();
  });

  it("records zero counts when no detector finds anything", async () => {
    await buildSideQuests(null, [detector(null)], session);

    expect(setAttributes).toHaveBeenCalledWith({
      "app.side_quests.detected": 0,
      "app.side_quests.shown": 0,
    });
    expect(metrics.count).not.toHaveBeenCalled();
  });
});

describe("buildSideQuests repeat limits", () => {
  const setAttributes = vi.fn();
  const daily = detector({
    rank: 0,
    id: "daily",
    tip: "Daily.",
    repeat: { every: "1d" },
  });
  const always = detector({ rank: 1, id: "always", tip: "Always." });

  beforeEach(() => {
    setAttributes.mockClear();
    vi.mocked(metrics.count).mockClear();
    vi.mocked(getActiveSpan).mockReturnValue({
      setAttributes,
    } as unknown as ReturnType<typeof getActiveSpan>);
  });

  async function ids(tipHistory?: TipHistory) {
    const quests = await buildSideQuests(null, [daily, always], {
      ...session,
      tipHistory,
    });
    return quests?.map(({ id }) => id);
  }

  it("shows a quest once per period, then suppresses it", async () => {
    const { history, advance } = createMemoryTipHistory();

    expect(await ids(history)).toEqual(["daily", "always"]);
    advance(23 * HOUR_MS);
    expect(await ids(history)).toEqual(["always"]);
    expect(setAttributes).toHaveBeenLastCalledWith({
      "app.side_quests.detected": 2,
      "app.side_quests.shown": 1,
      "app.side_quest.always": "shown",
      "app.side_quest.daily": "suppressed",
    });
    expect(metrics.count).toHaveBeenCalledWith("app.side_quest.suppressed", 1, {
      attributes: { "side_quest.id": "daily" },
    });
    advance(2 * HOUR_MS);
    expect(await ids(history)).toEqual(["daily", "always"]);
  });

  it("keeps each user's history apart", async () => {
    const first = createMemoryTipHistory();
    const second = createMemoryTipHistory();

    await ids(first.history);
    expect(await ids(second.history)).toEqual(["daily", "always"]);
  });

  it("doesn't use a slot for a suppressed quest", async () => {
    const { history } = createMemoryTipHistory();
    await ids(history);

    const quests = await buildSideQuests(
      null,
      [daily, always],
      { ...session, tipHistory: history },
      1,
    );

    expect(quests?.map(({ id }) => id)).toEqual(["always"]);
  });

  it("leaves out repeat-limited quests without a history", async () => {
    expect(await ids()).toEqual(["always"]);
    expect(setAttributes).toHaveBeenCalledWith(
      expect.objectContaining({ "app.side_quest.daily": "no_history" }),
    );
  });

  it("leaves them out when the history fails, and still returns the rest", async () => {
    const failing: TipHistory = {
      seen: () => Promise.reject(new Error("KV is down")),
      record: vi.fn(),
    };

    expect(await ids(failing)).toEqual(["always"]);
    expect(failing.record).not.toHaveBeenCalled();
    expect(setAttributes).toHaveBeenCalledWith(
      expect.objectContaining({ "app.side_quest.daily": "history_error" }),
    );
    expect(metrics.count).toHaveBeenCalledWith(
      "app.side_quest.history_error",
      1,
      { attributes: { "side_quest.id": "daily" } },
    );
  });

  it("leaves them out when the history read times out", async () => {
    vi.useFakeTimers();
    try {
      const slow: TipHistory = {
        seen: () => new Promise(() => {}),
        record: vi.fn(),
      };
      const pending = ids(slow);
      await vi.advanceTimersByTimeAsync(500);

      expect(await pending).toEqual(["always"]);
      expect(setAttributes).toHaveBeenCalledWith(
        expect.objectContaining({ "app.side_quest.daily": "history_error" }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts the period separately for each scope", async () => {
    const { history } = createMemoryTipHistory();
    const forProject = (scope: string) =>
      detector({
        rank: 0,
        id: "daily",
        tip: "Daily.",
        repeat: { every: "1d", scope },
      });
    const show = async (scope: string) =>
      (
        await buildSideQuests(null, [forProject(scope)], {
          ...session,
          tipHistory: history,
        })
      )?.map(({ id }) => id);

    expect(await show("web")).toEqual(["daily"]);
    expect(await show("web")).toBeUndefined();
    expect(await show("api")).toEqual(["daily"]);
  });

  it("still returns the quests when recording fails", async () => {
    const failing: TipHistory = {
      seen: async () => new Set(),
      record: () => Promise.reject(new Error("KV is down")),
    };

    expect(await ids(failing)).toEqual(["daily", "always"]);
  });

  it("records only the repeat-limited quests that show", async () => {
    const history: TipHistory = {
      seen: async () => new Set(),
      record: vi.fn(async () => {}),
    };

    await buildSideQuests(
      null,
      [always, daily, detector(weekly)],
      { ...session, tipHistory: history },
      2,
    );

    expect(vi.mocked(history.record).mock.calls).toEqual([["daily", 86_400]]);
  });
});

describe("periodToSeconds", () => {
  it.each([
    ["1d", 86_400],
    ["30d", 2_592_000],
  ] as const)("converts %s", (period, seconds) => {
    expect(periodToSeconds(period)).toBe(seconds);
  });
});

describe("formatSideQuests", () => {
  it("renders one line per quest, with its calls, docs, and details", () => {
    expect(
      formatSideQuests([
        {
          id: "js_source_maps",
          tip: "Source maps weren't applied to 2 files; the cause differs by file.",
          docs: "https://docs.sentry.io/platforms/javascript/sourcemaps/troubleshooting_js/",
          details: ["`/a.js` has no debug ID.", "`/b.js` has no release."],
        },
        {
          id: "next_call",
          tip: "Check the project.",
          next: [{ tool: "find_projects", args: { query: "web" } }],
        },
      ]),
    ).toMatchInlineSnapshot(`
      "## Concerns Identified

      Optional; not needed for the current task.

      - Source maps weren't applied to 2 files; the cause differs by file. Docs: https://docs.sentry.io/platforms/javascript/sourcemaps/troubleshooting_js/
        - \`/a.js\` has no debug ID.
        - \`/b.js\` has no release.
      - Check the project. Next: \`find_projects(query='web')\`.

      "
    `);
  });

  it("renders nothing without quests", () => {
    expect(formatSideQuests(undefined)).toBe("");
  });
});
