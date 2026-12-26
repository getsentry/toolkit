import {
  AgentExecutionError,
  UserInputError,
  ConfigurationError,
  LLMProviderError,
} from "../errors";
import {
  ApiError,
  ApiClientError,
  ApiPermissionError,
  ApiRateLimitError,
  ApiServerError,
  getSentryAuthChallenge,
  isApiAuthenticationErrorDeep,
} from "../api-client";
import { logIssue, logWarn, type LogIssueOptions } from "../telem/logging";
import { formatFeedbackSuggestion } from "./tool-helpers/feedback-suggestion";
import { APICallError, NoObjectGeneratedError, RetryError } from "ai";
import type { ToolConfig } from "../tools/types";
import type { ServerContext, TransportType } from "../types";

/**
 * Type guard to identify user input validation errors.
 */
export function isUserInputError(error: unknown): error is UserInputError {
  return error instanceof UserInputError;
}

/**
 * Type guard to identify configuration errors.
 */
export function isConfigurationError(
  error: unknown,
): error is ConfigurationError {
  return error instanceof ConfigurationError;
}

/**
 * Type guard to identify LLM provider errors.
 */
export function isLLMProviderError(error: unknown): error is LLMProviderError {
  return error instanceof LLMProviderError;
}

/**
 * Type guard for unexpected embedded-agent failures that already created a
 * Sentry issue at the agent boundary.
 */
export function isAgentExecutionError(
  error: unknown,
): error is AgentExecutionError {
  return error instanceof AgentExecutionError;
}

/**
 * Type guard to identify API errors.
 */
export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/**
 * Type guard to identify API client errors (4xx).
 */
export function isApiClientError(error: unknown): error is ApiClientError {
  return error instanceof ApiClientError;
}

/**
 * Type guard to identify API server errors (5xx).
 */
export function isApiServerError(error: unknown): error is ApiServerError {
  return error instanceof ApiServerError;
}

/**
 * Issue options for an upstream Sentry API 5xx.
 *
 * The error message carries upstream detail text, so capturing it bare
 * fragments one failure mode into a new issue per message variant
 * ("Internal Server Error", "Internal Error", "<none>", …). Fingerprinting
 * by status collapses those variants into one issue per status code. That
 * issue spans every tool, so the tool name goes in a tag to facet on.
 */
export function apiServerErrorLogIssueOptions(
  error: ApiServerError,
  toolName?: string,
): LogIssueOptions {
  const status = String(error.status ?? "unknown");
  return {
    fingerprint: ["api-server-error", status],
    tags: {
      api_error_status: status,
      ...(toolName && { "gen_ai.tool.name": toolName }),
    },
  };
}

/**
 * The 403 from a token that lacks every scope the endpoint accepts, found on
 * `error` or within the first few levels of its `cause`, since tools may
 * rewrap API errors.
 */
export function findInsufficientScopeError(
  error: unknown,
): ApiPermissionError | undefined {
  return findPermissionError(error, (e) => e.isInsufficientScopeError());
}

/**
 * A 403 that carries no scope challenge (the account lacks the role or project
 * access), found on `error` or within the first few levels of its `cause`.
 */
export function findPermissionDeniedError(
  error: unknown,
): ApiPermissionError | undefined {
  return findPermissionError(error, (e) => !e.isInsufficientScopeError());
}

function findPermissionError(
  error: unknown,
  matches: (error: ApiPermissionError) => boolean,
): ApiPermissionError | undefined {
  let current = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if (current instanceof ApiPermissionError && matches(current)) {
      return current;
    }
    current = current.cause;
  }
  return undefined;
}

/**
 * Type guard to identify AI SDK API call errors.
 */
export function isAPICallError(error: unknown): error is APICallError {
  return APICallError.isInstance(error);
}

const GENERIC_CONFIG_ERROR_MESSAGE = [
  "**Feature Unavailable**",
  "This feature is temporarily unavailable due to a server configuration issue.",
  "The service operator has been notified. Please try again later.",
].join("\n\n");

const GENERIC_AI_PROVIDER_ERROR_MESSAGE = [
  "**Feature Unavailable**",
  "AI-powered features are temporarily unavailable because the upstream AI provider rejected or could not complete this request.",
  "Other Sentry MCP tools that do not require AI should still work. Please try again later.",
].join("\n\n");

/**
 * Expected/user-facing tool failures that should return a formatted MCP error
 * response without creating a Sentry issue or recording a span exception.
 *
 * Includes AI provider outages (budget exhaustion, rate limits, region blocks,
 * 5xx/network failures from the upstream LLM) so tool calls degrade cleanly.
 */
export function isExpectedToolError(error: unknown): boolean {
  if (
    isUserInputError(error) ||
    isConfigurationError(error) ||
    isLLMProviderError(error) ||
    // Already reported once in callEmbeddedAgent; do not record again on the span.
    isAgentExecutionError(error) ||
    isApiClientError(error) ||
    isApiAuthenticationErrorDeep(error)
  ) {
    return true;
  }

  // AI SDK provider failures are expected at the tool boundary once converted
  // or handled as availability issues. Includes 4xx, 5xx, transport errors, and
  // RetryError wrappers emitted after the SDK exhausts retries.
  if (isAPICallError(error) || RetryError.isInstance(error)) {
    return true;
  }

  return NoObjectGeneratedError.isInstance(error);
}

/**
 * Format a server-side configuration error for user display.
 *
 * For HTTP transport, the detailed message is hidden (the user cannot fix
 * server-side configuration) — the error is logged to Sentry and a generic
 * message is returned instead.
 * For stdio/unset transport, the detailed parts are returned as-is.
 */
function formatServerConfigError(
  error: Error,
  detailedParts: string[],
  options?: { transport?: TransportType | undefined },
): string {
  if (options?.transport === "http") {
    logIssue(error);
    return GENERIC_CONFIG_ERROR_MESSAGE;
  }
  return detailedParts.join("\n\n");
}

/**
 * Format an AI provider availability failure for user display.
 *
 * These are expected operational failures (budget limits, rate limits, region
 * restrictions, provider outages). Always log as a warning — never create a
 * Sentry issue per request — and hide provider internals on HTTP transport.
 */
function formatAiProviderError(
  error: Error,
  detailedParts: string[],
  options?: { transport?: TransportType | undefined },
): string {
  logWarn(error, {
    loggerScope: ["error-handling", "llm-provider"],
    contexts: {
      aiProvider: {
        errorType: error.name,
        transport: options?.transport ?? null,
      },
    },
  });

  if (options?.transport === "http") {
    return GENERIC_AI_PROVIDER_ERROR_MESSAGE;
  }
  return detailedParts.join("\n\n");
}

/**
 * Format an error for user display with markdown formatting.
 * This is used by tool handlers to format errors for MCP responses.
 *
 * When transport is "http", server configuration errors create a Sentry issue
 * and return a generic message (users can't fix server-side config).
 * AI provider outages are different: they always log as warnings and return a
 * graceful availability message so a provider budget/outage does not flood issues.
 * When transport is "stdio" or undefined, detailed messages are returned
 * (operators/users can fix their own config).
 *
 * SECURITY: Only return trusted error messages to prevent prompt injection vulnerabilities.
 * We trust: Sentry API errors, our own UserInputError/ConfigurationError messages, and system templates.
 */
export async function formatErrorForUser(
  error: unknown,
  options?: {
    transport?: TransportType | undefined;
    /**
     * Session the call ran in. Its tool surface decides whether to suggest
     * reporting likely bugs; its credential hooks decide how to explain a 401.
     */
    session?: Pick<
      ServerContext,
      "availableToolNames" | "onUpstreamUnauthorized" | "credentialRouter"
    >;
    /** MCP tool that failed, tagged on captured upstream 5xx issues. */
    toolName?: string | undefined;
  },
): Promise<string> {
  // Only failures that point at a Sentry MCP bug suggest feedback; input,
  // auth, rate limit, configuration, and provider outage errors do not.
  const withFeedbackSuggestion = (
    parts: string[],
    condition: string,
  ): string[] => {
    const suggestion = options?.session
      ? formatFeedbackSuggestion(condition, options.session)
      : null;
    return suggestion ? [...parts, suggestion] : parts;
  };

  // Checked before input errors: a missing scope can arrive wrapped in one,
  // and its "try again" advice would send the agent into retries that cannot
  // succeed with the same token.
  const insufficientScopeError = findInsufficientScopeError(error);
  if (insufficientScopeError) {
    return [
      "**Missing Permission**",
      insufficientScopeError.toUserMessage(),
      "Reconnect Sentry with a token or authorization that includes one of these scopes, then try again.",
    ].join("\n\n");
  }

  // A 403 without a scope challenge comes from the account's role or project
  // access, not from the input, so the "try again" advice below would only
  // trigger retries that cannot succeed.
  const permissionDeniedError = findPermissionDeniedError(error);
  if (permissionDeniedError) {
    return [
      "**Permission Denied**",
      permissionDeniedError.toUserMessage(),
      "This account does not have access to the requested resource. Retrying the same call will not help; ask an organization Owner or Manager for access, or use a different organization or project.",
    ].join("\n\n");
  }

  if (isUserInputError(error)) {
    return [
      "**Input Error**",
      "It looks like there was a problem with the input you provided.",
      error.message,
      "You may be able to resolve the issue by addressing the concern and trying again.",
    ].join("\n\n");
  }

  if (isConfigurationError(error)) {
    return formatServerConfigError(
      error,
      [
        "**Configuration Error**",
        "There appears to be a configuration issue with your setup.",
        error.message,
        "Please check your environment configuration and try again.",
      ],
      options,
    );
  }

  if (isLLMProviderError(error)) {
    return formatAiProviderError(
      error,
      [
        "**AI Provider Error**",
        "The AI provider service is not available for this request.",
        error.message,
        "This is a service availability issue. Other non-AI tools should still work.",
      ],
      options,
    );
  }

  // Unexpected agent failure already filed a Sentry issue in callEmbeddedAgent.
  // Return a graceful tool error without creating a second issue.
  if (isAgentExecutionError(error)) {
    const parts = [
      "**AI Processing Error**",
      "The AI agent failed to complete this request.",
      "The service operator has been notified. Please try again, or rephrase your request.",
    ];
    if (error.eventId) {
      parts.push(`**Event ID**: ${error.eventId}`);
    }
    return withFeedbackSuggestion(parts, "If rephrasing does not help").join(
      "\n\n",
    );
  }

  // Handle AI SDK APICallError / RetryError that weren't converted to
  // LLMProviderError. This is a defensive layer - ideally callEmbeddedAgent
  // converts these. Treat all provider API failures as availability issues so
  // tool calls degrade gracefully instead of creating per-request Sentry issues.
  if (isAPICallError(error) || RetryError.isInstance(error)) {
    const statusCode = isAPICallError(error) ? error.statusCode : undefined;
    const detail =
      statusCode && statusCode >= 500
        ? "The AI provider is currently unavailable."
        : statusCode && statusCode >= 400
          ? "The AI provider rejected this request."
          : "The AI provider could not complete this request.";

    return formatAiProviderError(
      error,
      [
        "**AI Provider Error**",
        detail,
        error.message,
        "This is a service availability issue. Other non-AI tools should still work.",
      ],
      options,
    );
  }

  // Defensive: NoObjectGeneratedError is normally handled in callEmbeddedAgent,
  // but catch any that escape (e.g., from future code paths).
  if (NoObjectGeneratedError.isInstance(error)) {
    return withFeedbackSuggestion(
      [
        "**AI Processing Error**",
        "The AI was unable to process your query. Please try rephrasing your request.",
      ],
      "If rephrasing does not help",
    ).join("\n\n");
  }

  // Upstream 401 isn't a user-input problem — prompt re-authorization instead
  // of routing through the generic Input Error template below. Deep check
  // handles tools that rewrap the original with `{ cause: apiError }`.
  if (isApiAuthenticationErrorDeep(error)) {
    // Sentry still accepts the token but wants the user to act first, such
    // as enabling 2FA for an org that requires it; signing in to this server
    // again can't help.
    const challenge = getSentryAuthChallenge(error);
    if (challenge) {
      return [
        "**Sentry Requires Action**",
        `Sentry refused this request until you act in Sentry: ${challenge.message ?? "see Sentry"} (\`${challenge.code}\`).`,
        "Resolve it in Sentry (for example, enable two-factor authentication on your account), then retry. This session stays signed in.",
      ].join("\n\n");
    }
    // With no hook to revoke a grant or refresh the token, the client sent
    // its own token (e.g. Sentry-Bearer), so re-authorizing here can't help.
    const session = options?.session;
    if (
      session &&
      !session.onUpstreamUnauthorized &&
      !session.credentialRouter
    ) {
      return [
        "**Access Token Rejected**",
        "Sentry rejected the access token this client sent (HTTP 401): it is expired, revoked, or invalid. This server cannot refresh a token the client supplies, so retrying will fail the same way.",
        "Replace the token in the client's configuration (for example the `Sentry-Bearer` header) with a valid one, then reconnect.",
      ].join("\n\n");
    }
    return [
      "**Authorization Expired**",
      "Sentry rejected the stored access token for this session. Please re-authorize to continue.",
    ].join("\n\n");
  }

  // A 429 isn't an input problem either. Tell the agent when to come back and
  // that parallel tool calls are what usually trips the per-second limit.
  if (error instanceof ApiRateLimitError) {
    return [
      "**Rate Limited**",
      "The Sentry API is rate limiting these requests. Short waits are already retried automatically.",
      error.toUserMessage(),
      "Call Sentry tools one at a time instead of in parallel, and don't repeat this call before then.",
    ].join("\n\n");
  }

  // Handle ApiClientError (4xx) - user input errors, should NOT be logged to Sentry
  if (isApiClientError(error)) {
    const statusText = error.status
      ? `There was an HTTP ${error.status} error with your request to the Sentry API.`
      : "There was an error with your request.";

    return [
      "**Input Error**",
      statusText,
      error.toUserMessage(),
      "You may be able to resolve the issue by addressing the concern and trying again.",
    ].join("\n\n");
  }

  // Handle ApiServerError (5xx) - system errors, SHOULD be logged to Sentry
  if (isApiServerError(error)) {
    const eventId = logIssue(
      error,
      apiServerErrorLogIssueOptions(error, options?.toolName),
    );
    const statusText = error.status
      ? `There was an HTTP ${error.status} server error with the Sentry API.`
      : "There was a server error.";

    const parts = ["**Error**", statusText, error.message];
    if (eventId) {
      parts.push(`**Event ID**: ${eventId}`);
    }
    parts.push("Please contact support if the problem persists.");
    return withFeedbackSuggestion(parts, "If this keeps failing").join("\n\n");
  }

  // Handle generic ApiError (shouldn't happen with new hierarchy, but just in case)
  if (isApiError(error)) {
    const statusText = error.status
      ? `There was an HTTP ${error.status} error with your request to the Sentry API.`
      : "There was an error with your request.";

    return [
      "**Error**",
      statusText,
      error.message,
      "You may be able to resolve the issue by addressing the concern and trying again.",
    ].join("\n\n");
  }

  const eventId = logIssue(error);

  const parts = [
    "**Error**",
    "It looks like there was a problem communicating with the Sentry API.",
    "Please report the following to the user for the Sentry team:",
  ];
  if (eventId) {
    parts.push(`**Event ID**: ${eventId}`);
  }
  if (process.env["NODE_ENV"] !== "production") {
    const errorMsg = error instanceof Error ? error.message : String(error);
    if (errorMsg) {
      parts.push(errorMsg);
    }
  }
  return withFeedbackSuggestion(parts, "If this keeps failing").join("\n\n");
}

/**
 * Invoke a tool's onError hook for failure telemetry, isolated so a misbehaving
 * hook can't disrupt the surrounding error handling. Call this at every point
 * where a tool handler is run and may throw.
 */
export function recordToolFailure(
  tool: Pick<ToolConfig, "onError">,
  error: unknown,
  params: Record<string, unknown>,
  context: ServerContext,
): void {
  try {
    tool.onError?.(error, params, context);
  } catch {}
}
