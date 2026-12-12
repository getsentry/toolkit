import { parseEventTimestamp } from "../../../../packages/cli/src/commands/local/timestamp.ts";
import type { WorkspaceView } from "./workspace.ts";

export type ConnectionState =
  | "connecting"
  | "connected"
  | "closed"
  | "reconnecting"
  | "missing"
  | "failed";

export type ConnectionPresentation = {
  label: string;
  tone: "neutral" | "success" | "warning";
};

export function getConnectionPresentation(
  connection: ConnectionState,
): ConnectionPresentation {
  switch (connection) {
    case "connected":
      return { label: "Connected to local receiver", tone: "success" };
    case "closed":
      return { label: "Capture stopped", tone: "neutral" };
    case "connecting":
      return { label: "Connecting to local receiver", tone: "neutral" };
    case "reconnecting":
      return { label: "Reconnecting to local receiver", tone: "warning" };
    case "missing":
      return { label: "Waiting for a local stream", tone: "neutral" };
    case "failed":
      return { label: "Receiver unavailable", tone: "warning" };
  }
}

export function getWorkspaceEmptyState({
  view,
  label,
  singularLabel,
  filtered,
  state,
}: {
  view: WorkspaceView;
  label: string;
  singularLabel: string;
  filtered: boolean;
  state: "capturing" | "saved" | "offline" | "cleared";
}): { title: string; description: string } {
  const items = label.toLowerCase();
  if (filtered) {
    return {
      title: `No matching ${items}`,
      description: `Adjust the filter or clear it to see all ${items} in this capture.`,
    };
  }
  if (state === "saved") {
    return {
      title: `No ${items} saved`,
      description: `This capture has stopped and its saved history contains no ${items}.`,
    };
  }
  if (state === "offline") {
    return {
      title: `No ${items} displayed`,
      description:
        "Reconnect to the receiver to load available capture history. History already displayed remains in this tab.",
    };
  }
  if (state === "cleared") {
    return {
      title: `No ${items} displayed`,
      description:
        "Clear view only affects this tab. Reload the capture to restore saved history; the receiver may have trimmed older events.",
    };
  }
  const triggers: Record<WorkspaceView, string> = {
    queries: "Run an instrumented database query in your app.",
    resources: "Load instrumented browser resources in your app.",
    "web-vitals":
      "Load a browser page with SDK performance measurements enabled.",
    attachments: "Send an SDK event with a file attachment.",
    live: `Send an SDK ${singularLabel} from your app to this receiver.`,
    traces:
      "Trigger an instrumented request or operation in your app to send a trace to this receiver.",
    errors:
      "Trigger a test error or failed request in your app and send it to this receiver.",
    logs: "Send a structured log through your app's Sentry SDK to this receiver.",
    ai: "Run an instrumented AI operation in your app to send its spans to this receiver.",
    envelopes:
      "Send an event through your app's Sentry SDK to inspect its raw envelope here.",
    sdks: "Run your app with SDK session tracking or client reporting enabled to send session and client reports.",
    feedback: "Submit user feedback through a supported SDK to this receiver.",
    profiles:
      "Enable SDK profiling and run an operation in your app to send profiling data to this receiver.",
  };
  return { title: `No ${items} captured`, description: triggers[view] };
}

/**
 * The last folder of a POSIX or Windows path, such as `cli` for
 * `/src/toolkit/packages/cli/`. A root such as `/` or `C:\\` stays whole.
 */
export function folderName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const name = trimmed.slice(
    Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1,
  );
  return name && !name.endsWith(":") ? name : path;
}

/**
 * The last three folders of a POSIX or Windows path after "…", such as
 * `…/toolkit/packages/cli`, so runs from same-named folders stay apart.
 * Shorter paths stay whole.
 */
export function shortPath(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  let start = trimmed.length;
  for (let folders = 0; folders < 3; folders++) {
    start = Math.max(
      trimmed.lastIndexOf("/", start - 1),
      trimmed.lastIndexOf("\\", start - 1),
    );
    if (start <= 0) return path;
  }
  return `\u2026${trimmed.slice(start)}`;
}

/** A count with its noun, such as "1 span" or "3 spans". */
export function pluralize(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function toDate(timestamp: number | string): Date | undefined {
  const value = parseEventTimestamp(timestamp);
  if (value === undefined) return;
  // Epoch seconds from SDKs; larger numbers are already milliseconds.
  return new Date(value < 1_000_000_000_000 ? value * 1_000 : value);
}

/** Show an SDK timestamp (epoch seconds or milliseconds, or ISO) in local time. */
export function formatTimestamp(
  timestamp: number | string | undefined,
): string {
  if (timestamp === undefined) return "unknown time";
  return toDate(timestamp)?.toLocaleTimeString() ?? String(timestamp);
}

const TIME_WITH_MILLISECONDS: Intl.DateTimeFormatOptions = {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  fractionalSecondDigits: 3,
};

/**
 * Like formatTimestamp, with the local date added when it is not today. Pass
 * `milliseconds` where events can be closer together than a second.
 */
export function formatDateTime(
  timestamp: number | string,
  { milliseconds = false }: { milliseconds?: boolean } = {},
): string {
  const date = toDate(timestamp);
  if (!date) return String(timestamp);
  const time = milliseconds
    ? date.toLocaleTimeString(undefined, TIME_WITH_MILLISECONDS)
    : date.toLocaleTimeString();
  return date.toDateString() === new Date().toDateString()
    ? time
    : `${date.toLocaleDateString()} ${time}`;
}

const TIME_AGO_UNITS = [
  { ms: 86_400_000, unit: "day" },
  { ms: 3_600_000, unit: "hour" },
  { ms: 60_000, unit: "min" },
] as const;

/** How long ago a time was, such as "just now", "2 mins ago" or "1 hour ago". */
export function formatTimeAgo(time: number, now: number): string {
  const elapsed = Math.max(0, now - time);
  for (const { ms, unit } of TIME_AGO_UNITS) {
    if (elapsed >= ms)
      return `${pluralize(Math.floor(elapsed / ms), unit)} ago`;
  }
  return "just now";
}
