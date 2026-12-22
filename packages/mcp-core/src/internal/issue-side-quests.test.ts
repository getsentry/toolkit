import { getActiveSpan, metrics } from "@sentry/core";
import { eventFixture, sourceMapDebugFixture } from "@sentry/mcp-server-mocks";
import { assert, describe, expect, it, vi } from "vitest";
import { EventSchema, SourceMapDebugSchema } from "../api-client/schema";
import type { SourceMapDebug } from "../api-client/types";
import { createMemoryTipHistory } from "../test-utils/tip-history";
import {
  ISSUE_SIDE_QUEST_IDS,
  buildIssueSideQuests,
} from "./issue-side-quests";

vi.mock("@sentry/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sentry/core")>();
  return {
    ...actual,
    getActiveSpan: vi.fn(),
    metrics: { ...actual.metrics, count: vi.fn() },
  };
});

const session = { experimentalMode: false };
const files = ["/a.js", "/b.js", "/c.js"];

/**
 * The fixture's three raw frames, each from its own bundle, with a source map
 * error for each and one more for `/d.js`, which has no frame.
 */
function eventWithFourFiles() {
  const fixture = structuredClone(eventFixture);
  for (const entry of fixture.entries) {
    if (entry.type !== "exception" || !("values" in entry.data)) {
      continue;
    }
    for (const value of entry.data.values ?? []) {
      if (!("rawStacktrace" in value)) {
        continue;
      }
      for (const [index, frame] of value.rawStacktrace.frames.entries()) {
        frame.absPath = files[index] ?? frame.absPath;
      }
    }
  }
  return EventSchema.parse({
    ...fixture,
    user: { ...fixture.user, id: "8f3c2a" },
    errors: [...files, "/d.js"].map((url) => ({
      type: "js_no_source",
      message: "Source code was not found",
      data: { url },
    })),
  });
}

describe("buildIssueSideQuests", () => {
  it("uses unique snake_case ids, which analytics depend on", () => {
    const ids = Object.values(ISSUE_SIDE_QUEST_IDS);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/);
    }
  });

  it("puts the issue's project on the span only", async () => {
    const setAttributes = vi.fn();
    vi.mocked(metrics.count).mockClear();
    vi.mocked(getActiveSpan).mockReturnValueOnce({
      setAttributes,
    } as unknown as ReturnType<typeof getActiveSpan>);

    await buildIssueSideQuests(
      { event: eventWithFourFiles(), projectId: "42" },
      session,
    );

    expect(setAttributes).toHaveBeenCalledWith({
      "app.side_quests.detected": 1,
      "app.side_quests.shown": 1,
      "app.side_quest.js_source_maps": "shown",
      "app.side_quest.js_source_maps.project_ids": "42",
    });
    expect(vi.mocked(metrics.count).mock.calls).toEqual([
      [
        "app.side_quest.shown",
        1,
        {
          attributes: { "side_quest.id": "js_source_maps" },
        },
      ],
    ]);
  });

  it("keeps the projects a detector named", async () => {
    const setAttributes = vi.fn();
    vi.mocked(metrics.count).mockClear();
    vi.mocked(getActiveSpan).mockReturnValueOnce({
      setAttributes,
    } as unknown as ReturnType<typeof getActiveSpan>);
    const event = EventSchema.parse({
      ...structuredClone(eventFixture),
      title: "TypeError: Failed to fetch",
      type: "error",
      contexts: { browser: { name: "Chrome", type: "browser" } },
      platform: "javascript",
      sdk: { name: "sentry.javascript.react", version: "10.0.0" },
      errors: [],
      entries: [
        {
          type: "exception",
          data: { values: [{ type: "TypeError", value: "Failed to fetch" }] },
        },
      ],
    });
    const tracingProject = {
      id: 7,
      slug: "web",
      name: "web",
      platform: "javascript-react",
      firstTransactionEvent: false,
    };

    await buildIssueSideQuests(
      { event, projectId: "42", tracingProject },
      { ...session, tipHistory: createMemoryTipHistory().history },
    );

    const projectIds = Object.fromEntries(
      vi
        .mocked(metrics.count)
        .mock.calls.map(([, , options]) => [
          options?.attributes?.["side_quest.id"],
          options?.attributes?.["side_quest.project_ids"],
        ]),
    );
    expect(projectIds).toEqual({
      missing_user_identity: undefined,
      network_error_spans_never_sent: "7",
    });
    expect(setAttributes).toHaveBeenCalledWith(
      expect.objectContaining({
        "app.side_quest.missing_user_identity.project_ids": "42",
        "app.side_quest.network_error_spans_never_sent.project_ids": "7",
      }),
    );
  });

  it("lists each file's cause when the causes differ", async () => {
    const event = eventWithFourFiles();
    const debug = SourceMapDebugSchema.parse(sourceMapDebugFixture);
    // `/b.js` has a debug ID, but nothing was uploaded for it
    setFrameDebugId(debug, 1, "41f4b626-efd6-5847-915c-69f5d33361fb");

    expect(
      await buildIssueSideQuests({ event, sourceMapDebug: debug }, session),
    ).toMatchInlineSnapshot(`
      [
        {
          "details": [
            "\`/a.js\` and \`/c.js\` have no debug ID, and the project has no debug ID uploads. Inject debug IDs with the bundler plugin or \`sentry-cli sourcemaps inject\`, deploy, then upload those same files.",
            "\`/b.js\` has debug ID \`41f4b626-efd6-5847-915c-69f5d33361fb\`, but no source file or source map with it was uploaded. Upload the deployed build output after injecting debug IDs, with the bundler plugin or \`sentry-cli sourcemaps upload\`.",
            "1 more file: the source file or its source map was not found. Upload source maps for this release from the same build that was deployed.",
          ],
          "docs": "https://docs.sentry.io/platforms/javascript/sourcemaps/troubleshooting_js/",
          "id": "js_source_maps",
          "tip": "Source maps weren't applied to 4 files, so frames may be minified; the cause differs by file.",
        },
      ]
    `);
  });

  it("keeps the remainder when three files have three causes", async () => {
    const event = eventWithFourFiles();
    const debug = SourceMapDebugSchema.parse(sourceMapDebugFixture);
    // `/b.js` and `/c.js` each have their own debug ID, with nothing uploaded
    setFrameDebugId(debug, 1, "41f4b626-efd6-5847-915c-69f5d33361fb");
    setFrameDebugId(debug, 2, "6f88580e-719d-56bb-81e1-afad5d3d78ac");

    const [quest] =
      (await buildIssueSideQuests({ event, sourceMapDebug: debug }, session)) ??
      [];

    // the third cause joins the remainder, so `/d.js` is still explained
    expect(quest?.details).toMatchInlineSnapshot(`
      [
        "\`/a.js\` has no debug ID, and the project has no debug ID uploads. Inject debug IDs with the bundler plugin or \`sentry-cli sourcemaps inject\`, deploy, then upload those same files.",
        "\`/b.js\` has debug ID \`41f4b626-efd6-5847-915c-69f5d33361fb\`, but no source file or source map with it was uploaded. Upload the deployed build output after injecting debug IDs, with the bundler plugin or \`sentry-cli sourcemaps upload\`.",
        "\`/c.js\` and 1 more: the source file or its source map was not found. Upload source maps for this release from the same build that was deployed.",
      ]
    `);
  });
});

function setFrameDebugId(
  debug: SourceMapDebug,
  frameIndex: number,
  debugId: string,
): void {
  const frame = debug.exceptions[0]?.frames[frameIndex];
  assert(frame, `Fixture has no frame at index ${frameIndex}`);
  frame.debug_id_process.debug_id = debugId;
}
