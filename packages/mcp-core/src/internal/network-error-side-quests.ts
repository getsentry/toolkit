import { inlineCode } from "@sentry/toolkit-core/markdown";
import type { Event, Project } from "../api-client/types";
import {
  getSetupDocs,
  getSetupSentences,
  hasSentData,
} from "./search-side-quests";
import type { SideQuestCandidate, SideQuestDetector } from "./side-quests";

// Analytics query this id as a span attribute and metric tag, so renaming it
// breaks dashboards.
const NETWORK_ERROR_SPANS_NEVER_SENT = "network_error_spans_never_sent";

const NETWORK_ERROR = new RegExp(
  [
    "failed to fetch",
    "networkerror",
    "network error",
    "network request failed",
    "fetch failed",
    "typeerror: load failed",
    "err_network",
    "err_connection_\\w+",
    "the network connection was lost",
    "the internet connection appears to be offline",
    "could not connect to the server",
    "timeout of \\d+ms exceeded",
    "request timed out",
    "signal timed out",
    "gateway time-?out",
    "bad gateway",
    "service unavailable",
    "internal server error",
    "status(?: code)?:? 5\\d\\d",
    "http (?:error )?5\\d\\d",
  ].join("|"),
);

// Chunk loads are network errors too, but a trace doesn't explain a failed
// deploy asset, and 4xx responses are the client's own fault.
const NOT_TRACEABLE =
  /dynamically imported module|importscripts|chunkload|loading (?:css )?chunk|status code 4\d\d|\b4\d\d client error/;

const NON_BROWSER_SDKS = /react-native|electron/;

export interface NetworkErrorSideQuestInput {
  /** The project of a browser network error. */
  tracingProject?: Project | undefined;
  /** The org is in the side quest experiment's control group. */
  tracingHeldOut?: boolean | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function getErrorText(event: Event): string {
  const exceptions = event.entries.flatMap(({ type, data }) => {
    if (type !== "exception" || !isRecord(data)) {
      return [];
    }
    const values = Array.isArray(data["values"])
      ? data["values"]
      : [data["value"]];
    return values.flatMap((value) =>
      isRecord(value)
        ? [`${asText(value["type"])}: ${asText(value["value"])}`]
        : [],
    );
  });
  return [event.title, event.message ?? "", ...exceptions]
    .join(" || ")
    .toLowerCase();
}

/** Whether the event is a request failure in a browser app, where a trace shows the request. */
export function isBrowserNetworkError(
  event: Event,
  projectPlatform: string | null | undefined,
): boolean {
  // Server runtimes such as Cloudflare Workers and Deno also send platform
  // javascript, but set a runtime context that browsers don't.
  if (
    event.type !== "error" ||
    event.platform !== "javascript" ||
    event.contexts?.["runtime"] !== undefined ||
    !projectPlatform?.startsWith("javascript") ||
    NON_BROWSER_SDKS.test(event.sdk?.name ?? "")
  ) {
    return false;
  }
  const text = getErrorText(event);
  return NETWORK_ERROR.test(text) && !NOT_TRACEABLE.test(text);
}

const detectSpansNeverSent: SideQuestDetector<NetworkErrorSideQuestInput> = ({
  tracingProject: project,
  tracingHeldOut,
}): SideQuestCandidate | null => {
  // Only an explicit false means never; older Sentry versions omit the flag.
  if (!project || hasSentData(project, "spans") !== false) {
    return null;
  }
  const platform = project.platform ?? "";
  return {
    rank: 20,
    id: NETWORK_ERROR_SPANS_NEVER_SENT,
    repeat: { every: "30d", scope: String(project.id) },
    heldOut: tracingHeldOut === true,
    projectIds: [String(project.id)],
    tip: [
      `Project ${inlineCode(project.slug)} has never sent spans, so this error's trace has no spans.`,
      "With tracing, a failed request becomes a span with its URL, status, and timing, linked to the backend's spans when the backend sends them.",
      ...getSetupSentences(platform, "spans"),
    ].join(" "),
    docs: getSetupDocs(platform, "spans"),
  };
};

export const NETWORK_ERROR_DETECTORS: readonly SideQuestDetector<NetworkErrorSideQuestInput>[] =
  [detectSpansNeverSent];
