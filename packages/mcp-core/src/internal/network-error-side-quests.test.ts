import { eventFixture } from "@sentry/mcp-server-mocks";
import { describe, expect, it, vi } from "vitest";
import { EventSchema } from "../api-client/schema";
import type { Project } from "../api-client/types";
import { createMemoryTipHistory } from "../test-utils/tip-history";
import { buildIssueSideQuests } from "./issue-side-quests";
import { isBrowserNetworkError } from "./network-error-side-quests";

function browserError(
  type: string,
  value: string,
  sdk = "sentry.javascript.react",
) {
  return EventSchema.parse({
    ...structuredClone(eventFixture),
    title: `${type}: ${value}`,
    type: "error",
    contexts: { browser: { name: "Chrome", type: "browser" } },
    platform: "javascript",
    sdk: { name: sdk, version: "10.0.0" },
    entries: [{ type: "exception", data: { values: [{ type, value }] } }],
  });
}

function project(
  slug: string,
  firstTransactionEvent?: boolean,
  id = slug.length,
): Project {
  return {
    id,
    slug,
    name: slug,
    platform: "javascript-react",
    ...(firstTransactionEvent !== undefined && { firstTransactionEvent }),
  };
}

describe("isBrowserNetworkError", () => {
  it.each([
    ["TypeError", "Failed to fetch"],
    ["TypeError", "NetworkError when attempting to fetch resource."],
    ["TypeError", "Load failed"],
    ["AxiosError", "Network Error"],
    ["AxiosError", "timeout of 10000ms exceeded"],
    ["AxiosError", "Request failed with status code 503"],
    ["Error", "HTTP Client Error with status code: 500"],
    ["Error", "HTTP error! status: 502"],
    ["Error", "Response status: 503"],
    ["Error", "HTTP Error 599"],
    ["TypeError", "The network connection was lost."],
    ["TypeError", "The Internet connection appears to be offline."],
    ["TypeError", "Could not connect to the server."],
    ["TimeoutError", "signal timed out"],
    ["Error", "Request timed out"],
  ])("matches %s: %s", (type, value) => {
    expect(
      isBrowserNetworkError(browserError(type, value), "javascript-react"),
    ).toBe(true);
  });

  it.each([
    ["TypeError", "Cannot read properties of undefined (reading 'id')"],
    [
      "ChunkLoadError",
      "Loading chunk 123 failed. (timeout: https://example.com/1.js)",
    ],
    ["AxiosError", "Request failed with status code 404"],
    [
      "TypeError",
      "Failed to fetch dynamically imported module: https://example.com/assets/Page-abc.js",
    ],
    ["TypeError", "Failed to fetch (loading CSS chunk 12 failed)"],
    ["NotAllowedError", "The operation either timed out or was not allowed."],
    ["Error", "Session timed out"],
  ])("skips %s: %s", (type, value) => {
    expect(
      isBrowserNetworkError(browserError(type, value), "javascript-react"),
    ).toBe(false);
  });

  it("skips server and app events", () => {
    const event = browserError("TypeError", "Failed to fetch");
    expect(
      isBrowserNetworkError(
        { ...event, platform: "node" },
        "javascript-nextjs",
      ),
    ).toBe(false);
    expect(isBrowserNetworkError(event, "node-express")).toBe(false);
    expect(
      isBrowserNetworkError(
        browserError(
          "TypeError",
          "Network request failed",
          "sentry.javascript.react-native",
        ),
        "javascript-react",
      ),
    ).toBe(false);
  });

  it("skips user feedback that mentions a network error", () => {
    const event = browserError("TypeError", "Failed to fetch");
    expect(
      isBrowserNetworkError(
        {
          ...event,
          type: "generic",
          title: "User Feedback: I keep getting a network error",
        },
        "javascript-react",
      ),
    ).toBe(false);
  });

  it("skips server runtimes that send platform javascript", () => {
    const event = browserError("TypeError", "fetch failed");
    expect(
      isBrowserNetworkError(
        {
          ...event,
          contexts: { runtime: { name: "cloudflare", type: "runtime" } },
        },
        "javascript-react",
      ),
    ).toBe(false);
  });

  it("counts a browser event in a full-stack project", () => {
    expect(
      isBrowserNetworkError(
        browserError("TypeError", "Failed to fetch"),
        "javascript-nextjs",
      ),
    ).toBe(true);
  });
});

describe("network error tracing tip", () => {
  const event = browserError("TypeError", "Failed to fetch");

  it("names the project and how to turn on tracing", async () => {
    const { history } = createMemoryTipHistory();
    const quests = await buildIssueSideQuests(
      { event, tracingProject: project("web", false) },
      { experimentalMode: false, tipHistory: history },
    );
    expect(quests?.find(({ id }) => id === "network_error_spans_never_sent"))
      .toMatchInlineSnapshot(`
      {
        "docs": "https://docs.sentry.io/platforms/javascript/guides/react/tracing/",
        "id": "network_error_spans_never_sent",
        "tip": "Project \`web\` has never sent spans, so this error's trace has no spans. With tracing, a failed request becomes a span with its URL, status, and timing, linked to the backend's spans when the backend sends them. Add \`Sentry.browserTracingIntegration()\` and set \`tracesSampleRate\` in \`Sentry.init\`. Sentry links traces to errors, and tracing has its own included quota.",
      }
    `);
  });

  it.each([
    ["has sent spans", true],
    ["has no flag", undefined],
  ])("stays quiet when the project %s", async (_, sent) => {
    const { history } = createMemoryTipHistory();
    const quests = await buildIssueSideQuests(
      { event, tracingProject: project("web", sent) },
      { experimentalMode: false, tipHistory: history },
    );
    expect(quests?.map(({ id }) => id) ?? []).not.toContain(
      "network_error_spans_never_sent",
    );
  });

  it("shows once a month for each project", async () => {
    const { history, advance } = createMemoryTipHistory();
    const show = async (slug: string) =>
      (
        await buildIssueSideQuests(
          { event, tracingProject: project(slug, false) },
          { experimentalMode: false, tipHistory: history },
        )
      )?.some(({ id }) => id === "network_error_spans_never_sent") ?? false;

    expect(await show("web")).toBe(true);
    expect(await show("web")).toBe(false);
    expect(await show("admin")).toBe(true);
    advance(31 * 86_400_000);
    expect(await show("web")).toBe(true);
  });

  it("counts the period per project ID, not slug", async () => {
    const { history } = createMemoryTipHistory();
    const show = async (id: number) =>
      (
        await buildIssueSideQuests(
          { event, tracingProject: project("web", false, id) },
          { experimentalMode: false, tipHistory: history },
        )
      )?.some(
        ({ id: questId }) => questId === "network_error_spans_never_sent",
      ) ?? false;

    expect(await show(1)).toBe(true);
    expect(await show(2)).toBe(true);
    expect(await show(1)).toBe(false);
  });

  it("only counts a held-out organization", async () => {
    const seen = vi.fn(async () => new Set<string>());
    const record = vi.fn(async () => {});
    const quests = await buildIssueSideQuests(
      {
        event,
        tracingProject: project("web", false),
        tracingHeldOut: true,
      },
      { experimentalMode: false, tipHistory: { seen, record } },
    );
    expect(quests?.map(({ id }) => id) ?? []).not.toContain(
      "network_error_spans_never_sent",
    );
    expect(seen).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it("doesn't show without a history", async () => {
    const quests = await buildIssueSideQuests(
      { event, tracingProject: project("web", false) },
      { experimentalMode: false },
    );
    expect(quests?.map(({ id }) => id) ?? []).not.toContain(
      "network_error_spans_never_sent",
    );
  });
});
