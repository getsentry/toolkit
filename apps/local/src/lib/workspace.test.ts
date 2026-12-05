import { describe, expect, test } from "vitest";
import { decodeEnvelope, type LocalFeedItem } from "./spotlight.ts";
import { jsCaptureMessage } from "@/test-fixtures/sdk-message.ts";
import {
  eventListLabel,
  isAiEvent,
  pickDefaultSelection,
  workspaceForItem,
  workspaceFromPath,
  workspacePath,
  workspaceViews,
} from "./workspace.ts";
import { workspaceNavigationFor } from "./workspace-navigation.ts";

describe("workspace routes", () => {
  test("maps retained events to their canonical workspaces", () => {
    expect(
      workspaceForItem({
        id: "raw",
        type: "envelope",
        text: "[]",
        payload: [],
      }),
    ).toBe("envelopes");
    expect(
      workspaceForItem({
        id: "error",
        type: "event",
        text: "{}",
        payload: {},
        metadata: { title: "Broken", level: "error" },
      }),
    ).toBe("errors");
    expect(
      workspaceForItem({
        id: "levelless-exception",
        type: "event",
        text: "{}",
        payload: {
          exception: { values: [{ type: "TypeError", value: "Broken" }] },
        },
        metadata: { title: "TypeError: Broken" },
      }),
    ).toBe("errors");
    expect(
      workspaceForItem({
        id: "ai",
        type: "span",
        text: "{}",
        payload: {},
        metadata: { title: "Prompt", operation: "gen_ai.invoke_agent" },
      }),
    ).toBe("ai");
  });

  test("uses Live Activity for the compatible root and unknown paths", () => {
    expect(workspaceFromPath("/")).toBe("live");
    expect(workspaceFromPath("/not-a-workspace")).toBe("live");
    expect(workspacePath("traces")).toBe("/traces");
  });
});

describe("AI classification", () => {
  test.each(["queue.wait", "auto.http.aiohttp", "email.send"])(
    "keeps ordinary %s telemetry in traces",
    (value) => {
      const item = {
        id: "span",
        type: "span",
        text: "{}",
        payload: {},
        metadata: { title: "work", operation: value, origin: value },
      };
      expect(isAiEvent(item)).toBe(false);
      expect(workspaceForItem(item)).toBe("traces");
    },
  );
  test.each([
    "ai.chat",
    "gen_ai.invoke_agent",
    "llm.generate",
    "auto.ai.openai",
  ])("recognizes the AI namespace in %s", (value) =>
    expect(
      isAiEvent({
        id: "span",
        type: "span",
        text: "{}",
        payload: {},
        metadata: { title: "Prompt", operation: value },
      }),
    ).toBe(true),
  );
});

describe("default selection", () => {
  const item = (
    id: string,
    type: string,
    { level, receivedAt }: { level?: string; receivedAt?: number } = {},
  ): LocalFeedItem => ({
    id,
    type,
    text: "",
    payload: {},
    receivedAt,
    metadata: { title: id, ...(level ? { level } : {}) },
  });
  const session = item("session", "session");
  const request = item("request", "transaction", { receivedAt: 1 });
  const log = item("log", "log", { level: "info", receivedAt: 2 });
  const oldError = item("old-error", "event", {
    level: "error",
    receivedAt: 3,
  });
  const newError = item("new-error", "event", {
    level: "error",
    receivedAt: 9,
  });

  test("prefers the newest error, then the newest summarized item", () => {
    expect(pickDefaultSelection([session, oldError, request, log])).toBe(
      oldError,
    );
    expect(pickDefaultSelection([session, request, log])).toBe(log);
  });

  test("never picks sessions or client reports on their own", () => {
    expect(
      pickDefaultSelection([session, item("report", "client_report")]),
    ).toBeUndefined();
  });

  test("keeps the current pick for live items unless they rank higher", () => {
    const opened = 5;
    expect(pickDefaultSelection([oldError, newError], oldError, opened)).toBe(
      oldError,
    );
    expect(pickDefaultSelection([request, newError], request, opened)).toBe(
      newError,
    );
  });

  test("moves to the newest replayed item while retained events load", () => {
    expect(pickDefaultSelection([oldError, newError], oldError, 10)).toBe(
      newError,
    );
  });
});

describe("event list labels", () => {
  const transaction = (operation: string, title: string) =>
    decodeEnvelope(
      JSON.stringify([
        {},
        [
          [
            { type: "transaction" },
            {
              transaction: title,
              transaction_info: { source: "custom" },
              request: {
                url: "http://localhost:5050/transaction",
                method: "GET",
              },
              contexts: {
                trace: { trace_id: "t", span_id: "s", op: operation },
              },
            },
          ],
        ],
      ]),
      operation,
    )[0]!;

  test("custom transactions keep their name inside a request", () => {
    // sentry-python: start_transaction(name="custom-batch-job", op="task") in a Flask view.
    expect(eventListLabel(transaction("task", "custom-batch-job"))).toEqual({
      badge: "task",
      title: "custom-batch-job",
    });
  });

  test("browser pageloads and navigations show their op and page name", () => {
    expect(eventListLabel(transaction("pageload", "/orders/:id"))).toEqual({
      badge: "pageload",
      title: "/orders/:id",
    });
    expect(eventListLabel(transaction("navigation", "/settings"))).toEqual({
      badge: "navigation",
      title: "/settings",
    });
  });

  test("events are badged by what they carry and feedback by its message", () => {
    const decode = (type: string, payload: unknown) =>
      decodeEnvelope(JSON.stringify([{}, [[{ type }, payload]]]), type)[0]!;
    expect(
      eventListLabel(
        decode("event", { message: "Payment failed", level: "error" }),
      ),
    ).toEqual({ badge: "Message", title: "Payment failed" });
    expect(
      eventListLabel(
        decode("event", {
          exception: { values: [{ type: "ValueError", value: "bad" }] },
        }),
      ).badge,
    ).toBe("Exception");
    expect(eventListLabel(decode("event", jsCaptureMessage))).toEqual({
      badge: "Message",
      title: "Checkout retry limit reached",
    });
    expect(
      eventListLabel(
        decode("feedback", {
          contexts: { feedback: { message: "Checkout button failed" } },
          request: { url: "http://localhost/" },
        }),
      ).title,
    ).toBe("Checkout button failed");
  });

  test("request transactions show their method and route", () => {
    expect(eventListLabel(transaction("http.server", "tx"))).toEqual({
      badge: "GET",
      title: "/transaction",
    });
  });
});

describe("workspace navigation", () => {
  test("has an entry for every workspace view", () => {
    for (const view of workspaceViews) {
      expect(workspaceNavigationFor(view).id).toBe(view);
    }
  });
});
