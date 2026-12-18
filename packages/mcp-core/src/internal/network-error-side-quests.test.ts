import { eventFixture } from "@sentry/mcp-server-mocks";
import { describe, expect, it } from "vitest";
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
    platform: "javascript",
    sdk: { name: sdk, version: "10.0.0" },
    entries: [{ type: "exception", data: { values: [{ type, value }] } }],
  });
}

function project(slug: string, firstTransactionEvent?: boolean): Project {
  return {
    id: slug.length,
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
        "tip": "Project \`web\` has never sent spans to Sentry, so this network error has no trace. With tracing, Sentry shows the failed request, its timing, and the backend call it reached. Add \`Sentry.browserTracingIntegration()\` and set \`tracesSampleRate\` in \`Sentry.init\`. Sentry links traces to errors, and tracing has its own included quota.",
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
