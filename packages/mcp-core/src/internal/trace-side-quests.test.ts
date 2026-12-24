import { getActiveSpan } from "@sentry/core";
import { describe, expect, it, vi } from "vitest";
import { buildTraceSideQuests } from "./trace-side-quests";

vi.mock("@sentry/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sentry/core")>();
  return {
    ...actual,
    getActiveSpan: vi.fn(),
    metrics: { ...actual.metrics, count: vi.fn() },
  };
});

const session = { experimentalMode: false };
const SHOWN_ORG = "my-org";
const HELD_OUT_ORG = "acme";

function makeProject(
  slug: string,
  platform: string | null,
  firstTransactionEvent?: boolean,
) {
  return { id: slug, slug, name: slug, platform, firstTransactionEvent };
}

describe("buildTraceSideQuests", () => {
  it("offers tracing with the platform's step and docs", async () => {
    expect(
      await buildTraceSideQuests(
        { projects: [makeProject("app", "python-django", false)] },
        SHOWN_ORG,
        session,
      ),
    ).toEqual([
      {
        id: "trace_spans_never_sent",
        tip: "Project `app` has never sent spans to Sentry, so this trace has no spans. To see the requests and calls around an error, turn on tracing. Set `traces_sample_rate` in `sentry_sdk.init`. Sentry links traces to errors, and tracing has its own included quota.",
        docs: "https://docs.sentry.io/platforms/python/tracing/",
      },
    ]);
  });

  it("lists each project when there are several", async () => {
    const [quest] =
      (await buildTraceSideQuests(
        {
          projects: [
            makeProject("web", "javascript-react", false),
            makeProject("api", "go", false),
          ],
        },
        SHOWN_ORG,
        session,
      )) ?? [];
    expect(quest?.tip).toMatch(/^These projects have never sent spans/);
    expect(quest?.details).toEqual([
      "`web`: https://docs.sentry.io/platforms/javascript/guides/react/tracing/",
      "`api`: https://docs.sentry.io/platforms/go/tracing/",
    ]);
  });

  it.each([
    [
      "a project has sent spans",
      [makeProject("a", "go", false), makeProject("b", "go", true)],
    ],
    ["the flag is missing", [makeProject("a", "go")]],
    ["there are no projects", []],
  ])("returns nothing when %s", async (_, projects) => {
    expect(
      await buildTraceSideQuests({ projects }, SHOWN_ORG, session),
    ).toBeUndefined();
  });

  it("holds the tip back for the control half, and records it", async () => {
    const setAttributes = vi.fn();
    vi.mocked(getActiveSpan).mockReturnValueOnce({
      setAttributes,
    } as unknown as ReturnType<typeof getActiveSpan>);

    expect(
      await buildTraceSideQuests(
        { projects: [makeProject("app", "go", false)] },
        HELD_OUT_ORG,
        session,
      ),
    ).toBeUndefined();
    expect(setAttributes).toHaveBeenCalledWith({
      "app.side_quests.detected": 1,
      "app.side_quests.shown": 0,
      "app.side_quest.trace_spans_never_sent": "held_out",
      "app.side_quest.trace_spans_never_sent.project_ids": "app",
    });
  });
});
