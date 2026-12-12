import { describe, expect, test } from "vitest";
import {
  folderName,
  formatDateTime,
  formatTimeAgo,
  formatTimestamp,
  getConnectionPresentation,
  getWorkspaceEmptyState,
  pluralize,
  shortPath,
} from "./presentation.ts";
import { workspaceViews, type WorkspaceView } from "./workspace.ts";

describe("getConnectionPresentation", () => {
  test("describes an active local receiver as connected", () => {
    expect(getConnectionPresentation("connected")).toEqual({
      label: "Connected to local receiver",
      tone: "success",
    });
  });

  test("explains when no local stream has been provided", () => {
    expect(getConnectionPresentation("missing")).toEqual({
      label: "Waiting for a local stream",
      tone: "neutral",
    });
  });

  test("makes a failed receiver visible in the status control", () => {
    expect(getConnectionPresentation("failed")).toEqual({
      label: "Receiver unavailable",
      tone: "warning",
    });
  });

  test("describes a stopped capture without implying the receiver disconnected", () => {
    expect(getConnectionPresentation("closed")).toEqual({
      label: "Capture stopped",
      tone: "neutral",
    });
  });
});

describe("getWorkspaceEmptyState", () => {
  const logs = {
    view: "logs" as const,
    label: "Logs",
    singularLabel: "log",
    filtered: false,
  };

  test("filtered results take precedence over every lifecycle state", () => {
    for (const state of ["capturing", "saved", "offline", "cleared"] as const) {
      expect(
        getWorkspaceEmptyState({ ...logs, filtered: true, state }),
      ).toEqual(
        getWorkspaceEmptyState({ ...logs, filtered: true, state: "capturing" }),
      );
    }
  });

  test("filtered results name their scope and offer filter recovery", () => {
    const empty = getWorkspaceEmptyState({
      ...logs,
      filtered: true,
      state: "saved",
    });
    expect(empty.title).toBe("No matching logs");
    expect(empty.description).toMatch(/adjust.*filter|clear/i);
  });

  test("capturing views offer a relevant telemetry trigger", () => {
    const triggers: Record<WorkspaceView, RegExp> = {
      live: /send.*event/i,
      traces: /instrumented.*request|operation/i,
      errors: /error.*failed request/i,
      logs: /structured log/i,
      ai: /instrumented AI/i,
      envelopes: /SDK.*envelope/i,
      sdks: /session.*client report/i,
      feedback: /submit.*feedback/i,
      profiles: /profiling/i,
      queries: /instrumented database query/i,
      resources: /instrumented browser resources/i,
      "web-vitals": /performance measurements/i,
      attachments: /file attachment/i,
    };
    for (const view of workspaceViews) {
      expect(
        getWorkspaceEmptyState({
          ...logs,
          view,
          singularLabel: view === "live" ? "event" : logs.singularLabel,
          state: "capturing",
        }).description,
      ).toMatch(triggers[view]);
    }
  });

  test("saved captures explain the absence without promising new events", () => {
    const empty = getWorkspaceEmptyState({ ...logs, state: "saved" });
    expect(empty.title).toBe("No logs saved");
    expect(empty.description).toMatch(/capture has stopped/i);
    expect(empty.description).not.toMatch(/will appear|waiting|send|trigger/i);
  });

  test("offline views offer reconnection and preserve the tab's history", () => {
    const empty = getWorkspaceEmptyState({ ...logs, state: "offline" });
    expect(empty.title).toBe("No logs displayed");
    expect(empty.description).toMatch(/reconnect/i);
    expect(empty.description).toMatch(/history.*remain|retain.*history/i);
  });

  test("a cleared tab distinguishes reloadable history from receiver deletion", () => {
    const empty = getWorkspaceEmptyState({ ...logs, state: "cleared" });
    expect(empty.title).toBe("No logs displayed");
    expect(empty.description).toMatch(/Clear view only affects this tab/);
    expect(empty.description).toMatch(/reload.*capture/i);
    expect(empty.description).toMatch(/receiver.*trim/i);
  });
});

describe("formatTimestamp", () => {
  test("reads naive ISO times as UTC and numeric strings as epoch seconds", () => {
    const previous = process.env["TZ"];
    process.env["TZ"] = "Asia/Kolkata";
    try {
      const utc = new Date("2026-11-17T20:30:20.913Z");
      // sentry-python can send ISO times with no timezone; Relay reads them as UTC.
      expect(formatTimestamp("2026-11-17T20:30:20.913")).toBe(
        utc.toLocaleTimeString(),
      );
      expect(formatTimestamp("2026-11-17T20:30:20.913")).not.toBe(
        new Date("2026-11-17T20:30:20.913").toLocaleTimeString(),
      );
      expect(formatTimestamp("1794947420.913")).toBe(
        new Date(1794947420913).toLocaleTimeString(),
      );
      expect(formatDateTime("1794947420.913")).toContain(
        new Date(1794947420913).toLocaleTimeString(),
      );
      expect(formatTimestamp("not a time")).toBe("not a time");
    } finally {
      if (previous === undefined) delete process.env["TZ"];
      else process.env["TZ"] = previous;
    }
  });
});

test.each([
  [0, "0 spans"],
  [1, "1 span"],
  [2, "2 spans"],
])('pluralize(%i, "span") is %s', (count, label) => {
  expect(pluralize(count, "span")).toBe(label);
});

test.each([
  ["/src/toolkit/packages/cli", "cli"],
  ["/src/toolkit/packages/cli/", "cli"],
  ["C:\\Users\\me\\acme\\", "acme"],
  ["\\\\server\\share\\web", "web"],
  ["/", "/"],
  ["C:\\", "C:\\"],
])("folderName(%s) is %s", (path, name) => {
  expect(folderName(path)).toBe(name);
});

test.each([
  ["/vercel/sandbox/repos/toolkit/packages/cli", "\u2026/toolkit/packages/cli"],
  ["/home/me/src/acme-worker/packages/cli/", "\u2026/acme-worker/packages/cli"],
  ["C:\\Users\\me\\src\\acme\\cli", "\u2026\\src\\acme\\cli"],
  ["/toolkit/packages/cli", "/toolkit/packages/cli"],
  ["C:\\acme\\cli", "C:\\acme\\cli"],
  ["/", "/"],
])("shortPath(%s) is %s", (path, short) => {
  expect(shortPath(path)).toBe(short);
});

test("formatTimeAgo says how long ago something arrived", () => {
  const now = 1_000_000_000;
  expect(formatTimeAgo(now - 5_000, now)).toBe("just now");
  // A clock a little behind the event still reads as just now.
  expect(formatTimeAgo(now + 2_000, now)).toBe("just now");
  expect(formatTimeAgo(now - 60_000, now)).toBe("1 min ago");
  expect(formatTimeAgo(now - 150_000, now)).toBe("2 mins ago");
  expect(formatTimeAgo(now - 3_600_000, now)).toBe("1 hour ago");
  expect(formatTimeAgo(now - 3 * 86_400_000, now)).toBe("3 days ago");
});
