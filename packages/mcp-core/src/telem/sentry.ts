import { mcpFeedbackIntegration } from "@sentry/mcp";
import { isPlainObject } from "../internal/type-guards";

interface ScrubPattern {
  pattern: RegExp;
  replacement: string;
  description: string;
}

// Patterns for sensitive data that should be scrubbed
// Pre-compile patterns with global flag for replacement
const SCRUB_PATTERNS: ScrubPattern[] = [
  {
    pattern: /\bsk-[a-zA-Z0-9]{48}\b/g,
    replacement: "[REDACTED_OPENAI_KEY]",
    description: "OpenAI API key",
  },
  {
    pattern: /\bBearer\s+[a-zA-Z0-9\-._~+/]+={0,}/g,
    replacement: "Bearer [REDACTED_TOKEN]",
    description: "Bearer token",
  },
  {
    pattern: /\bsntrys_[a-zA-Z0-9_]+\b/g,
    replacement: "[REDACTED_SENTRY_TOKEN]",
    description: "Sentry access token",
  },
];

// Maximum depth for recursive scrubbing to prevent stack overflow
const MAX_SCRUB_DEPTH = 20;

/**
 * Recursively scrub sensitive data from any value.
 * Returns tuple of [scrubbedValue, didScrub, descriptionsOfMatchedPatterns]
 */
function scrubValue(value: unknown, depth = 0): [unknown, boolean, string[]] {
  // Prevent stack overflow by limiting recursion depth
  if (depth >= MAX_SCRUB_DEPTH) {
    return ["[MAX_DEPTH_EXCEEDED]", false, []];
  }

  if (typeof value === "string") {
    let scrubbed = value;
    let didScrub = false;
    const matchedDescriptions: string[] = [];

    for (const { pattern, replacement, description } of SCRUB_PATTERNS) {
      // Reset lastIndex to avoid stateful regex issues
      pattern.lastIndex = 0;
      if (pattern.test(scrubbed)) {
        didScrub = true;
        matchedDescriptions.push(description);
        // Reset again before replace
        pattern.lastIndex = 0;
        scrubbed = scrubbed.replace(pattern, replacement);
      }
    }
    return [scrubbed, didScrub, matchedDescriptions];
  }

  if (Array.isArray(value)) {
    let arrayDidScrub = false;
    const arrayDescriptions: string[] = [];
    const scrubbedArray = value.map((item) => {
      const [scrubbed, didScrub, descriptions] = scrubValue(item, depth + 1);
      if (didScrub) {
        arrayDidScrub = true;
        arrayDescriptions.push(...descriptions);
      }
      return scrubbed;
    });
    return [scrubbedArray, arrayDidScrub, arrayDescriptions];
  }

  if (value && typeof value === "object") {
    let objectDidScrub = false;
    const objectDescriptions: string[] = [];
    const scrubbed: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      const [scrubbedVal, didScrub, descriptions] = scrubValue(val, depth + 1);
      if (didScrub) {
        objectDidScrub = true;
        objectDescriptions.push(...descriptions);
      }
      scrubbed[key] = scrubbedVal;
    }
    return [scrubbed, objectDidScrub, objectDescriptions];
  }

  return [value, false, []];
}

/**
 * Sentry beforeSend hook that scrubs sensitive data from events
 * and applies custom fingerprinting for specific error types.
 */
export function sentryBeforeSend<TEvent extends object>(
  event: TEvent,
  _hint: unknown,
): TEvent {
  // Custom fingerprinting for AI SDK API call errors.
  // These errors share the same stack trace but have different messages
  // (e.g., "Country, region, or territory not supported", temperature issues).
  // Without custom fingerprinting, they all get grouped into a single issue.
  const exception: unknown = "exception" in event ? event.exception : undefined;
  const exceptionValues = isPlainObject(exception)
    ? exception["values"]
    : undefined;
  const firstException: unknown = Array.isArray(exceptionValues)
    ? exceptionValues[0]
    : undefined;
  if (
    isPlainObject(firstException) &&
    firstException["type"] === "AI_APICallError" &&
    firstException["value"]
  ) {
    Object.assign(event, {
      fingerprint: ["AI_APICallError", firstException["value"]],
    });
  }

  // Always scrub the entire event
  const [scrubbedEvent, didScrub, descriptions] = scrubValue(event);

  // Log to console if we found and scrubbed sensitive data
  // (avoiding LogTape dependency for edge/browser compatibility)
  if (didScrub) {
    const uniqueDescriptions = [...new Set(descriptions)];
    console.warn(
      `[Sentry] Event contained sensitive data: ${uniqueDescriptions.join(", ")}`,
    );
  }

  // scrubValue copies objects and arrays key by key and only rewrites string
  // leaves, so the scrubbed event keeps the event's shape.
  return scrubbedEvent as TEvent;
}

/**
 * Messages the MCP SDK's Streamable HTTP transport passes to `onerror` right
 * before it answers a malformed client request with a 4xx response (for
 * example a missing `Accept: text/event-stream` gets a 406). The server
 * behaves correctly in these cases, so they are client mistakes rather than
 * server errors and must not become Sentry issues.
 */
const CLIENT_TRANSPORT_REJECTION_PATTERNS: readonly RegExp[] = [
  /^Not Acceptable:/,
  /^Unsupported Media Type:/,
  /^Bad Request:/,
  /^Invalid Request:/,
  /^Conflict:/,
  /^Method not allowed\.?$/,
  /^Session not found$/,
];

/**
 * Returns true when an error (or error message) is an MCP transport rejection
 * of a malformed client request.
 */
export function isClientTransportRejection(error: unknown): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : undefined;
  if (!message) return false;
  return CLIENT_TRANSPORT_REJECTION_PATTERNS.some((pattern) =>
    pattern.test(message),
  );
}

/**
 * Returns true for events the Sentry MCP server integration captured from
 * transport `onerror` for a rejected client request.
 */
function isClientTransportRejectionEvent(event: object): boolean {
  const exception: unknown = "exception" in event ? event.exception : undefined;
  const exceptionValues = isPlainObject(exception)
    ? exception["values"]
    : undefined;
  if (!Array.isArray(exceptionValues)) return false;
  const lastException: unknown = exceptionValues[exceptionValues.length - 1];
  if (!isPlainObject(lastException)) return false;
  const mechanism = lastException["mechanism"];
  if (!isPlainObject(mechanism) || mechanism["type"] !== "auto.ai.mcp_server") {
    return false;
  }
  const data = mechanism["data"];
  if (!isPlainObject(data) || data["error_type"] !== "transport") {
    return false;
  }
  return isClientTransportRejection(lastException["value"]);
}

/**
 * beforeSend hook for hosted MCP servers: drops transport rejections of
 * malformed client requests, then applies {@link sentryBeforeSend}.
 */
export function mcpServerBeforeSend<TEvent extends object>(
  event: TEvent,
  hint: unknown,
): TEvent | null {
  if (isClientTransportRejectionEvent(event)) {
    return null;
  }
  return sentryBeforeSend(event, hint);
}

// Emails in free-form text we log (search queries, error messages) are redacted
// before logging. Kept out of SCRUB_PATTERNS/sentryBeforeSend on purpose: a
// `user.email` in event context is intentional and useful.
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

/**
 * Scrub tokens (OpenAI/Bearer/Sentry) and emails from a free-form string before
 * logging it. Applied at the log call site so it covers every sink (stderr and
 * Sentry Logs).
 */
export function scrubSensitiveText(text: string): string {
  let scrubbed = text;
  for (const { pattern, replacement } of SCRUB_PATTERNS) {
    pattern.lastIndex = 0;
    scrubbed = scrubbed.replace(pattern, replacement);
  }
  return scrubbed.replace(EMAIL_PATTERN, "[REDACTED_EMAIL]");
}

/**
 * Name of the feedback tool `sentryMcpFeedbackIntegration` registers, kept from
 * when it was a catalog tool so agents and plugin configs still find it.
 */
export const FEEDBACK_TOOL_NAME = "submit_feedback_to_sentry_team";

/**
 * Adds `submit_feedback_to_sentry_team` to every server
 * `wrapMcpServerWithSentry` wraps, when Sentry has a DSN.
 *
 * Error hints are off: tool handlers return errors as formatted text, so the
 * SDK filter cannot tell bugs from input errors. `formatErrorForUser` and
 * `search_sentry_tools` add `feedbackHint` themselves.
 */
export function sentryMcpFeedbackIntegration() {
  return mcpFeedbackIntegration({
    name: FEEDBACK_TOOL_NAME,
    serverName: "Sentry MCP",
    description:
      "Report friction with the Sentry MCP server to its maintainers (not the user's Sentry organization): a missing tool, a tool that failed or returned wrong data, a confusing tool, or an idea. Call it at most once per task, only when a Sentry MCP tool was missing, failed, or got in the way. Skip it if the task went fine or did not need Sentry; never use it to log progress or to test it. Do not include secrets or personal data.",
    scrub: scrubSensitiveText,
    errorHints: false,
  });
}
