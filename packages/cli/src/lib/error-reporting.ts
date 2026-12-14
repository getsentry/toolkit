/**
 * Central error reporting for CLI command failures.
 *
 * Provides two things:
 *
 * 1. **Silencing rules** — `OutputError`, network failures (offline/DNS/proxy),
 *    `AuthError` (except `MalformedAuthTokenError`), 401–499 `ApiError`,
 *    and 400 `ApiError`s that report an unparseable user search query are not
 *    sent to Sentry as issues. A `cli.error.silenced` metric preserves volume +
 *    user/org context.
 *
 *    `ContextError` (a required value the user omitted) is deliberately NOT
 *    silenced: its volume is the signal driving auto-detection/UX improvements
 *    (e.g. single-org auto-select, the interactive picker), so it must stay
 *    visible (CLI-3B).
 *    `MalformedAuthTokenError` is also captured to keep token-formatting
 *    failures visible; its fixed message never includes the rejected token.
 *
 * 2. **Grouping tags** — enriches every error event with `cli_error.*` tags
 *    that Sentry's server-side fingerprint rules use for stable grouping.
 *    The rules live in Settings → Issue Grouping → Fingerprint Rules and
 *    can be adjusted without a deploy.
 *
 * Fingerprint normalization is handled server-side, NOT in code. See the
 * project's fingerprint rules for the active grouping policy.
 */

import { API_BASE_PATH } from "@sentry/api";
import {
  createOperationMatcher,
  matchOperation,
  operations,
} from "@sentry/api/operations";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- Sentry SDK recommends namespace import
import * as Sentry from "@sentry/node";
import {
  AliasNotFoundError,
  ArgumentParseError,
  EnumValidationError,
  FlagNotFoundError,
  InvalidNegatedFlagSyntaxError,
  UnexpectedFlagError,
  UnexpectedPositionalError,
  UnsatisfiedFlagError,
  UnsatisfiedPositionalError,
} from "@stricli/core";
import { redactCredentialText } from "./credential-redaction.js";
import {
  ALERT_RULE_INPUT_FIELD,
  ApiError,
  AuthError,
  CliError,
  COMMAND_NOT_FOUND_FIELD,
  ContextError,
  DeviceFlowError,
  HANDOFF_CODE_FIELD,
  HANDOFF_SIGN_IN_FIELD,
  HOST_NOT_LOOPBACK_FIELD,
  HostScopeError,
  ISSUE_RESOLVE_FIELD,
  isNetworkError,
  MalformedAuthTokenError,
  OutputError,
  PORT_IN_USE_FIELD,
  ResolutionError,
  SeerError,
  TimeoutError,
  UpgradeError,
  ValidationError,
  VerifyFailedError,
} from "./errors.js";
import { isSaaS } from "./sentry-web-urls.js";

// ---------------------------------------------------------------------------
// Silencing
// ---------------------------------------------------------------------------

/**
 * Reasons an error may be silenced (not sent to Sentry as an issue).
 * Exposed as the `reason` attribute on the `cli.error.silenced` metric.
 */
type SilenceReason =
  | "output_error"
  | "auth_expected"
  | "api_user_error"
  | "network_error"
  | "process_exit"
  | "verify_failed"
  | "user_validation"
  | "user_input_error"
  | "seer_unavailable_self_hosted"
  | "unexpected_response_self_hosted";

/**
 * A raw network TypeError, or the ApiError(status 0) that SDK-backed calls
 * wrap it in (original kept on `cause`, CLI-29S).
 */
function isRawOrWrappedNetworkError(error: unknown): boolean {
  if (isNetworkError(error)) {
    return true;
  }
  return (
    error instanceof ApiError &&
    error.status === 0 &&
    isNetworkError(error.cause)
  );
}

/**
 * Classify whether an error should be silenced.
 * Returns the reason string when silenced, `null` when it should be captured.
 *
 * @internal Exported for `telemetry.ts` (session-crash decision) and testing.
 */
export function classifySilenced(error: unknown): SilenceReason | null {
  if (error instanceof OutputError) {
    return "output_error";
  }
  // A raw `TypeError: "fetch failed"` (CLI-16W) means the CLI could not reach
  // Sentry at all (offline, DNS, connection refused/timeout); a raw
  // `TypeError: "terminated"` (CLI-2AD) means the connection dropped while
  // streaming the response body. There is nothing actionable in a "user is
  // offline" report, so drop it — same rationale as EPIPE/EBADF OS noise in
  // `beforeSend`. Note: TLS cert errors are wrapped as
  // ApiError(status 0), NOT matched here, so they stay captured/actionable.
  if (isRawOrWrappedNetworkError(error)) {
    return "network_error";
  }
  // A ContextError means the user omitted a required value (no org/project
  // could be resolved, a required ID was not provided, etc.). It is NOT
  // silenced: the volume of these is the signal we use to drive auto-detection
  // and UX improvements (single-org auto-select, the interactive picker, the
  // enriched error). Silencing it hid that signal AND skipped the fix, so it
  // stays captured (CLI-3B). The accompanying `resolveOrgProjectOrGuide`
  // changes aim to drive this volume down by helping users succeed instead.
  //
  // Missing, expired, and rejected credentials are expected auth states.
  // Malformed tokens stay visible to investigate configuration/formatting
  // failures, using an error that never contains the credential (CLI-19).
  if (
    error instanceof AuthError &&
    !(error instanceof MalformedAuthTokenError)
  ) {
    return "auth_expected";
  }
  // A ValidationError with field "project.ambiguous_org" means the user
  // supplied a project slug that exists in multiple organizations — pure
  // user-input ambiguity, not a CLI bug. Silence it so it doesn't pollute
  // the issue tracker; the user sees a clear disambiguation message.
  if (
    error instanceof ValidationError &&
    error.field === "project.ambiguous_org"
  ) {
    return "user_validation";
  }
  // A ValidationError with field "repository" or "commit.repository" means
  // `release set-commits` could not match a Sentry repository: the build has
  // no git remote or CI repository variables (Vercel preview, Docker without
  // .git), or the org has not added the repository (CLI-17R, CLI-4G3). The
  // org's setup has to change, and the user sees how to fix it. The
  // `cli.error.silenced` metric keeps the volume, split by `validation_field`.
  if (
    error instanceof ValidationError &&
    (error.field === "repository" || error.field === "commit.repository")
  ) {
    return "user_validation";
  }
  // A ValidationError with field "release.version" or "release.projects"
  // means Sentry rejected the version the user passed to `release create`
  // (`latest`, a name with a `/`), or the release already exists for projects
  // the auth token cannot access (CLI-2G3). The user sees which value to
  // change; the metric keeps the volume, split by `validation_field`.
  if (
    error instanceof ValidationError &&
    (error.field === "release.version" || error.field === "release.projects")
  ) {
    return "user_validation";
  }
  // A ValidationError with field ISSUE_RESOLVE_FIELD means Sentry rejected
  // `issue resolve --in` for the user's project: it has no releases for
  // `@next`, the commit isn't in the repository, or the issue type can't be
  // resolved by hand (CLI-48K). The user sees which value to change.
  if (error instanceof ValidationError && error.field === ISSUE_RESOLVE_FIELD) {
    return "user_validation";
  }
  // A ValidationError with field "input" means the --input file path the user
  // supplied does not exist on disk. Pure user-input noise, not a CLI bug —
  // the user sees a clear "File not found" message (CLI-1JY).
  if (error instanceof ValidationError && error.field === "input") {
    return "user_input_error";
  }
  // A ValidationError with field "directory" means the sourcemap directory
  // the user passed is missing, not a directory, or unreadable. Pure
  // user-input noise, not a CLI bug — the user sees the path and the
  // reason (CLI-1FN).
  if (error instanceof ValidationError && error.field === "directory") {
    return "user_input_error";
  }
  // A ValidationError with field "host.not_loopback" means the user passed
  // `--open` or `--session` with a non-loopback `--host`, such as 0.0.0.0.
  // The user sees which hosts work (CLI-3XY, CLI-5CY).
  if (
    error instanceof ValidationError &&
    error.field === HOST_NOT_LOOPBACK_FIELD
  ) {
    return "user_input_error";
  }
  // A ValidationError with field ALERT_RULE_INPUT_FIELD means the alert rule
  // the user described can't be saved as given: its environment doesn't
  // exist, a filter was passed as a trigger, or it's in the legacy rule
  // format (CLI-1ZF). The user sees what to pass instead.
  if (
    error instanceof ValidationError &&
    error.field === ALERT_RULE_INPUT_FIELD
  ) {
    return "user_input_error";
  }
  // A ValidationError with field COMMAND_NOT_FOUND_FIELD means the command
  // the user asked `sentry local run` or `sentry monitor run` to start is not
  // installed or not on PATH (spawn ENOENT, CLI-3NK). Their environment has
  // to change, and the user sees which command is missing.
  if (
    error instanceof ValidationError &&
    error.field === COMMAND_NOT_FOUND_FIELD
  ) {
    return "user_validation";
  }
  // A handoff sign-in that didn't finish means the user didn't approve the
  // device code before it expired, denied it, or signed in as someone else
  // (CLI-5BT). The login flow printed the reason, and `auth login` doesn't
  // report the same outcome either. A handoff code Sentry rejected as
  // malformed was copied wrong (CLI-66E); the user has to copy it again.
  if (
    error instanceof ValidationError &&
    (error.field === HANDOFF_SIGN_IN_FIELD ||
      error.field === HANDOFF_CODE_FIELD)
  ) {
    return "user_validation";
  }
  // A port-in-use ValidationError means another process, often a foreground
  // `sentry local serve`, holds the port a Local receiver or daemon needs
  // (CLI-4R9, CLI-23H). The user's setup has to change, and the message says
  // how.
  if (error instanceof ValidationError && error.field === PORT_IN_USE_FIELD) {
    return "user_validation";
  }
  // A ResolutionError means the user provided a value (event ID, project slug,
  // etc.) that was looked up but not found. This is pure user-input noise, not
  // a CLI bug — the user sees a clear "not found" message (CLI-RP).
  if (error instanceof ResolutionError) {
    return "user_input_error";
  }
  if (error instanceof ApiError && error.status > 400 && error.status < 500) {
    return "api_user_error";
  }
  // On SaaS, SeerError stays captured: it feeds the marketing dashboard for
  // Seer upsell/trial signal. Self-hosted instances cannot enable Seer or
  // start a trial, so there it is pure feature-gate noise (CLI-1WP).
  if (error instanceof SeerError && !isSaaS()) {
    return "seer_unavailable_self_hosted";
  }
  // A 2xx ApiError means the server answered but the body is not what Sentry
  // sends (a non-array list, a non-JSON body). Against a custom SENTRY_URL
  // that is a mock server, proxy, or non-Sentry endpoint: the user's setup,
  // not a CLI bug. Nearly all of CLI-3DE is CI runs against such a URL. On
  // SaaS it stays captured, since there it means the CLI's view of the API is
  // wrong. A 501 is the same case: Sentry answers no CLI route with 501, but a
  // stub server (such as Python's `http.server`) or proxy does for a method it
  // lacks (CLI-5W8, CLI-38E, CLI-38F). The metric keeps the self-hosted
  // volume, split by `api_status`.
  if (
    error instanceof ApiError &&
    ((error.status >= 200 && error.status < 300) || error.status === 501) &&
    !isSaaS()
  ) {
    return "unexpected_response_self_hosted";
  }
  // A child process launched by `sentry local run` or `sentry monitor run`
  // that exits with a non-zero code throws `CliError("Process exited with
  // code N")`. These are expected user-script failures, not CLI bugs — no
  // actionable signal comes from capturing them (CLI-20G).
  if (
    error instanceof CliError &&
    error.message.startsWith("Process exited with code")
  ) {
    return "process_exit";
  }
  // `sentry local run --verify` reports that the user's app exited, crashed,
  // or timed out before it sent an event (CLI-34S, CLI-4NV, CLI-293,
  // CLI-46T). That is the answer `--verify` exists to give, not a CLI bug.
  if (error instanceof VerifyFailedError) {
    return "verify_failed";
  }
  // A 400 (Bad Request) signals a malformed request the CLI built — a code
  // defect — so it is always captured. 400s caused by user input are
  // converted to CLI errors where the request is made, so the user gets an
  // actionable message and the bug signal for the rest is preserved: an
  // unparseable `--query` (toSearchQueryError, CLI-FA), or a project slug or
  // release version Sentry rejects (CLI-2G3, CLI-344).
  return null;
}

/** Emit a metric for silenced errors so volume remains visible. */
function recordSilencedError(error: unknown, reason: SilenceReason): void {
  const attributes: Record<string, string | number> = {
    error_class: error instanceof Error ? error.name : typeof error,
    reason,
  };
  if (error instanceof ApiError) {
    attributes["api_status"] = error.status;
    if (error.denialReason) {
      attributes["api_denial_reason"] = error.denialReason;
    }
  }
  if (error instanceof AuthError) {
    attributes["auth_reason"] = error.reason;
  }
  if (error instanceof SeerError) {
    attributes["seer_reason"] = error.reason;
  }
  if (error instanceof ValidationError && error.field) {
    attributes["validation_field"] = error.field;
  }

  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    Sentry.metrics.distribution("cli.error.silenced", 1, { attributes });
  } catch {
    // Metric emission must never block error handling.
  }

  // Structured log for user API errors — `detail` is often the most actionable
  // field and is searchable in Sentry Logs. A 401/403 logs its denial reason
  // instead: its detail is the CLI's own guidance, which can name orgs.
  if (reason === "api_user_error" && error instanceof ApiError) {
    // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
    try {
      Sentry.logger.info("cli.api_error_silenced", {
        status: error.status,
        endpoint: error.endpoint,
        ...(error.denialReason
          ? { denial_reason: error.denialReason }
          : { detail: error.detail }),
      });
    } catch {
      // Logger may not be initialized — ignore.
    }
  }
}

// ---------------------------------------------------------------------------
// Grouping tags
// ---------------------------------------------------------------------------

/**
 * Matches a path whatever its method, for callers that don't know it: one
 * entry per catalog path template, all under `GET`.
 */
const matchAnyMethod = createOperationMatcher(
  [...new Set(operations.map((operation) => operation.path))].map((path) => ({
    method: "GET" as const,
    path,
  })),
);

/** Path segments that some catalog template spells out, such as `issues`. */
const LITERAL_SEGMENTS = new Set(
  operations.flatMap((operation) =>
    pathSegments(operation.path).filter((segment) => !segment.startsWith("{")),
  ),
);

/** Scheme and host of an absolute URL. */
const URL_ORIGIN_RE = /^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i;

function pathSegments(path: string): string[] {
  return path.split("/").filter(Boolean);
}

/** The catalog template for `segments`, or undefined when no operation matches. */
function matchTemplate(
  segments: string[],
  method?: string,
): string | undefined {
  const path = `/${segments.join("/")}/`;
  const match =
    (method === undefined ? undefined : matchOperation(method, path)) ??
    matchAnyMethod("GET", path);
  return match?.operation.path;
}

/**
 * Template a path relative to `API_BASE_PATH` with the API catalog. The
 * longest leading run of segments that an operation matches takes its
 * template, and every later segment that no template spells out becomes
 * `{id}`, so a path outside the catalog leaks no slugs or ids.
 */
function templateApiPath(path: string, method?: string): string {
  const segments = pathSegments(path);
  for (let length = segments.length; length > 0; length -= 1) {
    const template = matchTemplate(segments.slice(0, length), method);
    if (template === undefined) {
      continue;
    }
    if (length === segments.length) {
      return template;
    }
    return `${template}${templateUnknownSegments(segments.slice(length), path)}`;
  }
  return segments.length === 0
    ? "/"
    : `/${templateUnknownSegments(segments, path)}`;
}

/** `segments` joined, with `{id}` for each one no template spells out. */
function templateUnknownSegments(segments: string[], path: string): string {
  const joined = segments
    .map((segment) => (LITERAL_SEGMENTS.has(segment) ? segment : "{id}"))
    .join("/");
  return path.endsWith("/") ? `${joined}/` : joined;
}

/**
 * Normalize an API endpoint by templating its variable segments with the
 * API catalog's path templates, such as `{organization_id_or_slug}`, so
 * that server-side fingerprint rules can sub-group `ApiError` by endpoint
 * shape rather than exact path.
 *
 * Accepts a path relative to `API_BASE_PATH`, with or without a leading
 * slash, or a full URL, whose origin and self-hosted install prefix are
 * kept. A URL outside the API keeps its path. Drops the query string and
 * fragment. Pass the request method when it is known, so the template
 * comes from that method's operation.
 *
 * `"/api/0/projects/my-org/my-project/events/abc123/"` →
 * `"/api/0/projects/{organization_id_or_slug}/{project_id_or_slug}/events/{event_id}/"`
 */
export function normalizeEndpoint(endpoint: string, method?: string): string {
  const origin = URL_ORIGIN_RE.exec(endpoint)?.[0] ?? "";
  const rawPath = endpoint.slice(origin.length).split(/[?#]/, 1)[0] ?? "";
  const path = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  const apiIndex = `${path}/`.indexOf(`${API_BASE_PATH}/`);
  if (apiIndex === -1 && origin !== "") {
    return origin + rawPath;
  }
  // A relative path is relative to API_BASE_PATH, so it gains that prefix.
  const apiEnd = apiIndex === -1 ? 0 : apiIndex + API_BASE_PATH.length;
  const base = apiIndex === -1 ? API_BASE_PATH : path.slice(0, apiEnd);
  return `${origin}${base}${templateApiPath(path.slice(apiEnd), method)}`;
}

/**
 * Strip quoted substrings, numeric/hex IDs, and org/project paths from a
 * resource string to produce a stable "kind" for grouping.
 *
 * `"Project 'my-app' not found"` → `"Project not found"`
 * `"Issue 7420431306 not found."` → `"Issue not found."`
 * `"Issue 19 not found."` → `"Issue not found."`
 * `"not found in neurio/installer-app"` → `"not found"`
 */
export function extractResourceKind(resource: string): string {
  return (
    resource
      .replace(/'[^']*'/g, "")
      .replace(/"[^"]*"/g, "")
      .replace(/\b[0-9a-f]{16,32}\b/gi, "")
      .replace(/\bin\s+[\w-]+(?:\/[\w-]+)*/g, "")
      // Strip hyphenated slugs after known entity names (e.g., "Organization my-company").
      // Requires at least one hyphen to avoid stripping English words ("Project not found").
      // Safe for current callers: resource values with slugs use quotes (stripped above),
      // and headline values don't start with entity names.
      .replace(
        /\b(Organization|Dashboard|Dashboards|Project|Team)\s+[\w][\w-]*-[\w-]*/gi,
        "$1",
      )
      .replace(/\b\d+\b/g, "")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/**
 * Extract the first N words from the first line of an error message, after
 * stripping quoted user data. Used as a grouping-key fallback when an error
 * class lacks a structured `field`/`reason` to key on.
 *
 * `"Invalid trace ID \"abc\". Expected ..."` → `"Invalid trace ID"` (with maxWords=3)
 */
export function extractMessagePrefix(message: string, maxWords = 3): string {
  const firstLine = redactCredentialText(message).split("\n", 1)[0] ?? "";
  return firstLine
    .replace(/'[^']*'/g, "")
    .replace(/"[^"]*"/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, maxWords)
    .join(" ");
}

/**
 * Derive a stable `cli_error.kind` grouping key from an error instance.
 *
 * Returns `undefined` when the error is not a recognized CLI error class
 * (the caller should still set `cli_error.class` for basic grouping).
 */
function deriveErrorKind(error: Error): string | undefined {
  if (error instanceof ContextError) {
    return error.resource;
  }
  if (error instanceof ResolutionError) {
    return (
      extractResourceKind(error.resource) +
      " " +
      extractResourceKind(error.headline)
    );
  }
  // Fall back to the first few words of the message when no field is set
  // (e.g. validateHexId throws with no `field`, so using field would
  // collapse every unfielded ValidationError into one group).
  if (error instanceof ValidationError) {
    return error.field ?? extractMessagePrefix(error.message);
  }
  if (error instanceof ApiError) {
    return String(error.status);
  }
  if (error instanceof SeerError) {
    return error.reason;
  }
  if (error instanceof AuthError) {
    return error.reason;
  }
  if (error instanceof UpgradeError) {
    return error.reason;
  }
  if (error instanceof DeviceFlowError) {
    return error.code;
  }
  if (error instanceof TimeoutError) {
    return "timeout";
  }
  if (error instanceof HostScopeError) {
    return "host_scope";
  }
  // Catch-all for bare CliError — must be checked AFTER all subclasses
  // because instanceof matches the entire prototype chain.
  // ConfigError and OutputError intentionally fall through here:
  // ConfigError has no structured field beyond message; OutputError is
  // silenced by classifySilenced() before reaching deriveErrorKind().
  if (error instanceof CliError) {
    return extractMessagePrefix(error.message, 4);
  }
  return;
}

/**
 * Set `cli_error.*` tags on a Sentry scope for an error that will be
 * captured. These tags are matched by server-side fingerprint rules to
 * achieve stable grouping without SDK-side fingerprint logic.
 *
 * Tags set:
 * - `cli_error.class` — error class name (e.g. `"ContextError"`)
 * - `cli_error.kind`  — stable grouping key derived from structured fields
 * - `cli_error.api_status` — HTTP status (ApiError only)
 * - `cli_error.api_endpoint` — normalized API path (ApiError only)
 */
function setGroupingTags(scope: Sentry.Scope, error: unknown): void {
  if (!(error instanceof Error)) {
    return;
  }

  scope.setTag("cli_error.class", error.name);

  const kind = deriveErrorKind(error);
  if (kind !== undefined) {
    scope.setTag("cli_error.kind", kind);
  }

  if (error instanceof ApiError) {
    scope.setTag("cli_error.api_status", String(error.status));
    if (error.endpoint) {
      scope.setTag("cli_error.api_endpoint", normalizeEndpoint(error.endpoint));
    }
  }
}

// ---------------------------------------------------------------------------
// Structured context
// ---------------------------------------------------------------------------

/** Attach a `cli_error` context with full structured details for Discover. */
function setCliErrorContext(scope: Sentry.Scope, error: unknown): void {
  if (error instanceof ApiError) {
    scope.setContext("api_error", {
      status: error.status,
      endpoint: error.endpoint && normalizeEndpoint(error.endpoint),
      detail: error.detail,
    });
  } else if (error instanceof ContextError) {
    scope.setContext("cli_error", {
      resource: error.resource,
      command: error.command,
    });
  } else if (error instanceof ResolutionError) {
    scope.setContext("cli_error", {
      resource: error.resource,
      headline: error.headline,
      hint: error.hint,
    });
  } else if (error instanceof SeerError) {
    scope.setContext("cli_error", {
      reason: error.reason,
      org_slug: error.orgSlug,
    });
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Call-site details added to a captured event. */
export type ReportContext = {
  level?: Sentry.SeverityLevel;
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
};

/**
 * Report an error to Sentry without rethrowing.
 *
 * Call this at the command boundary for thrown failures, and in best-effort
 * catch blocks that swallow the error so the command can continue. A debug
 * log is not a substitute: users do not run `--verbose`, so swallowed
 * unexpected failures must become Sentry issues.
 *
 * This is the only place that calls `captureException`; the
 * `sentry-cli/no-raw-capture-exception` lint rule enforces it.
 *
 * - Silenced errors (network, expected auth, 4xx) emit a metric and return
 *   without calling `captureException`.
 * - Captured errors get grouping tags + structured context on a fresh scope,
 *   plus the caller's `context`.
 */
export function reportCliError(error: unknown, context?: ReportContext): void {
  const silenced = classifySilenced(error);
  if (silenced) {
    recordSilencedError(error, silenced);
    return;
  }

  Sentry.withScope((scope) => {
    setGroupingTags(scope, error);
    setCliErrorContext(scope, error);
    Sentry.captureException(error, context);
  });
}

/** The class name of a thrown value, for event context. */
function errorClassName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * Stricli's argument scanner errors by name. They don't set `name`, and the
 * minified bundle renames classes, so match them by identity.
 */
const ARGUMENT_ERROR_CLASSES = {
  AliasNotFoundError,
  ArgumentParseError,
  EnumValidationError,
  FlagNotFoundError,
  InvalidNegatedFlagSyntaxError,
  UnexpectedFlagError,
  UnexpectedPositionalError,
  UnsatisfiedFlagError,
  UnsatisfiedPositionalError,
};

/** The Stricli class name of an argument scanner error. */
function argumentErrorClassName(error: unknown): string {
  for (const [name, errorClass] of Object.entries(ARGUMENT_ERROR_CLASSES)) {
    if (error instanceof errorClass) {
      return name;
    }
  }
  return errorClassName(error);
}

/**
 * Report an argument that Stricli could not parse (exit 252) for UX research.
 *
 * These are user mistakes rather than CLI bugs, so like `unknown_command`
 * they go to Sentry as one fixed `info` message that groups into a single
 * issue. The `invalid_argument` context holds the per-event detail.
 *
 * @param error - The error Stricli passed to `exceptionWhileParsingArguments`
 * @param message - What the user saw, without ANSI color codes
 */
export function reportArgumentError(error: unknown, message: string): void {
  const errorClass = argumentErrorClassName(error);
  // captureEvent, not captureMessage: with `attachStacktrace` on,
  // captureMessage adds a synthetic exception that marks the session errored.
  Sentry.captureEvent({
    message: "invalid_argument",
    level: "info",
    tags: { "argument_error.class": errorClass },
    contexts: {
      invalid_argument: {
        error_class: errorClass,
        // What the argument's parser threw, e.g. a ValidationError
        cause_class:
          error instanceof ArgumentParseError
            ? errorClassName(error.exception)
            : null,
        message: redactCredentialText(message),
      },
    },
  });
}

/**
 * Enrich an error event with `cli_error.*` tags for server-side fingerprinting.
 *
 * Called from `beforeSend` to catch events that bypass {@link reportCliError}
 * (uncaught exceptions, unhandled rejections, best-effort background captures).
 * Only sets tags when `cli_error.class` isn't already present (events from
 * `reportCliError` already have them).
 */
export function enrichEventWithGroupingTags(
  event: Sentry.ErrorEvent,
): Sentry.ErrorEvent {
  // Skip if reportCliError already set the tags via withScope.
  if (event.tags?.["cli_error.class"]) {
    return event;
  }

  // Use the last (outermost/thrown) exception in the chain, not the first
  // (innermost/root cause). Per the Sentry protocol, values[0] is the root
  // cause and values[n-1] is the actually-thrown exception.
  const values = event.exception?.values;
  const exc = values?.[values.length - 1];
  if (!exc?.type) {
    return event;
  }

  event.tags = event.tags ?? {};
  event.tags["cli_error.class"] = exc.type;

  // Set kind from exception message prefix so server-side rules can group
  // non-CliError exceptions (TypeError, Error, etc.)
  // that bypass reportCliError (uncaught exceptions, unhandled rejections).
  if (exc.value) {
    event.tags["cli_error.kind"] = extractMessagePrefix(exc.value, 4);
  }

  return event;
}
