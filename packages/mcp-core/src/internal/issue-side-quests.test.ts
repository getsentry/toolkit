import { eventFixture, sourceMapDebugFixture } from "@sentry/mcp-server-mocks";
import { assert, describe, expect, it } from "vitest";
import { EventSchema, SourceMapDebugSchema } from "../api-client/schema";
import type { SourceMapDebug } from "../api-client/types";
import {
  ISSUE_SIDE_QUEST_IDS,
  buildIssueSideQuests,
} from "./issue-side-quests";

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

  it("lists each file's cause when the causes differ", () => {
    const event = eventWithFourFiles();
    const debug = SourceMapDebugSchema.parse(sourceMapDebugFixture);
    // `/b.js` has a debug ID, but nothing was uploaded for it
    setFrameDebugId(debug, 1, "41f4b626-efd6-5847-915c-69f5d33361fb");

    expect(buildIssueSideQuests({ event, sourceMapDebug: debug }, session))
      .toMatchInlineSnapshot(`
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

  it("keeps the remainder when three files have three causes", () => {
    const event = eventWithFourFiles();
    const debug = SourceMapDebugSchema.parse(sourceMapDebugFixture);
    // `/b.js` and `/c.js` each have their own debug ID, with nothing uploaded
    setFrameDebugId(debug, 1, "41f4b626-efd6-5847-915c-69f5d33361fb");
    setFrameDebugId(debug, 2, "6f88580e-719d-56bb-81e1-afad5d3d78ac");

    const [quest] =
      buildIssueSideQuests({ event, sourceMapDebug: debug }, session) ?? [];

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

describe("missing conversation id", () => {
  // an identified user and no processing errors, so no other quest applies
  const event = EventSchema.parse({
    ...eventFixture,
    user: { ...eventFixture.user, id: "8f3c2a" },
    errors: [],
  });

  function getQuests(sdkName?: string, sdkVersion?: string) {
    return buildIssueSideQuests(
      { event, agentSpanWithoutConversation: { sdkName, sdkVersion } },
      session,
    );
  }

  it("suggests setting a conversation ID for a JavaScript agent", () => {
    expect(getQuests("sentry.javascript.node", "10.62.1"))
      .toMatchInlineSnapshot(`
      [
        {
          "docs": "https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/#tracking-conversations",
          "id": "missing_conversation_id",
          "tip": "This trace's agent spans have no conversation ID, so they aren't grouped in Conversations. If the agent serves a chat, call \`Sentry.setConversationId(chatId)\` with the chat's ID at the start of each request that makes AI calls; use a short opaque ID.",
        },
      ]
    `);
  });

  it("matches Python SDK names that carry the framework", () => {
    const [quest] = getQuests("sentry.python.django", "2.64.0") ?? [];

    expect(quest?.tip).toContain(
      "`sentry_sdk.ai.set_conversation_id(chat_id)`",
    );
    expect(quest?.docs).toBe(
      "https://docs.sentry.io/platforms/python/agent-tracing/#tracking-conversations",
    );
  });

  it("asks for an upgrade when the SDK can't feed Conversations", () => {
    const [quest] = getQuests("sentry.javascript.nextjs", "10.37.0") ?? [];

    expect(quest?.tip).toContain(
      "upgrade the SDK to 10.61.0 or later and call `Sentry.setConversationId(chatId)`",
    );
  });

  it("omits the upgrade when the SDK version is unknown", () => {
    const [quest] = getQuests("sentry.python") ?? [];

    expect(quest?.tip).not.toContain("upgrade");
  });

  it("skips SDKs without a conversation ID API", () => {
    expect(getQuests("sentry.ruby", "6.0.0")).toBeUndefined();
    expect(getQuests(undefined, "10.62.1")).toBeUndefined();
  });

  it("skips traces without an agent span missing the ID", () => {
    expect(buildIssueSideQuests({ event }, session)).toBeUndefined();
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
