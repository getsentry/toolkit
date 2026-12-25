/**
 * Sentry URL Parser
 *
 * Extracts org, project, issue, event, replay, and trace identifiers from Sentry web URLs.
 * Supports both SaaS (*.sentry.io) and self-hosted instances.
 *
 * For self-hosted URLs, also configures the SENTRY_URL environment variable
 * so that subsequent API calls reach the correct instance.
 */

import {
  matchSentryWebPage,
  type SentryWebPageMatch,
} from "@sentry/api/client";
import { isSaaSTrustOrigin } from "@sentry/toolkit-core/sentry-origin";
import {
  clearPersistedDefaultUrl,
  DEFAULT_SENTRY_HOST,
  DEFAULT_SENTRY_URL,
} from "./constants.js";
import {
  hasStoredAccountForHost,
  shouldPinSaaSForPastedUrl,
} from "./db/auth.js";
import { getEnv } from "./env.js";
import { HostScopeError } from "./errors.js";
import { tryNormalizeHexId } from "./hex-id.js";
import { logger } from "./logger.js";
import { getActiveTokenHost, isHostTrusted } from "./token-host.js";

const log = logger.withTag("url-parser");

const FEEDBACK_SLUG_RE = /^([a-z0-9][a-z0-9_-]*):(\d+)$/i;

/**
 * Components extracted from a Sentry web URL.
 *
 * `baseUrl` is always present. `org` is present for most URL patterns but
 * absent for share URLs on bare domains (e.g., `sentry.io/share/issue/...`).
 * All other fields are optional — presence depends on which URL pattern
 * was matched.
 */
export type ParsedSentryUrl = {
  /** Scheme + host of the Sentry instance (e.g., "https://sentry.io" or "https://sentry.example.com") */
  baseUrl: string;
  /** Organization slug from the URL path or subdomain (absent for share URLs without org context) */
  org?: string;
  /** Issue identifier — numeric group ID (e.g., "32886") or short ID (e.g., "CLI-G") */
  issueId?: string | undefined;
  /** Event ID from /issues/{id}/events/{eventId}/ paths */
  eventId?: string | undefined;
  /** Project slug from /settings/{org}/projects/{project}/ paths */
  project?: string | undefined;
  /** Trace ID from /organizations/{org}/traces/{traceId}/ paths */
  traceId?: string;
  /** Replay ID from replay detail URLs */
  replayId?: string;
  /** Share ID from /share/issue/{shareId}/ paths (32-char hex string) */
  shareId?: string;
  /** Dashboard ID from /dashboard/{id}/ paths (numeric string) */
  dashboardId?: string;
};

/** What a URL names in its organization. */
type UrlItem = Omit<ParsedSentryUrl, "baseUrl" | "org">;

/**
 * The current path of a page, for the ones that links from before a move
 * still use: `traces/{id}/` and `replays/{id}/`.
 */
function toCurrentPath(segments: string[]): string[] {
  const [root, ...rest] = segments;
  if (root === "traces" && rest.length > 0) {
    return [
      "explore",
      "traces",
      "trace",
      ...rest.slice(rest[0] === "trace" ? 1 : 0),
    ];
  }
  return root === "traces" || root === "replays"
    ? ["explore", ...segments]
    : segments;
}

/**
 * The web page at a path, or the one that the path is a part of: a tab such as
 * `issues/{id}/activity/` belongs to `issues/{id}/`.
 */
function findPage(segments: string[]): SentryWebPageMatch | undefined {
  for (let length = segments.length; length > 0; length -= 1) {
    // The SDK decodes parameters. Escape them, so callers get what the URL has
    // and `%2F` can't turn into a separator.
    const path = segments.slice(0, length).join("/").replaceAll("%", "%25");
    const match = matchSentryWebPage(`/${path}/`);
    if (match) {
      return match;
    }
  }
  return;
}

/** What a web page shows, or null when its ID is malformed. */
function pageItem(match: SentryWebPageMatch): UrlItem | null {
  switch (match.page) {
    case "issue":
      return { issueId: match.path.issue_id };
    case "issueEvent":
      return { issueId: match.path.issue_id, eventId: match.path.event_id };
    case "trace":
      return { traceId: match.path.trace_id };
    case "replay": {
      const replayId = tryNormalizeHexId(match.path.replay_id);
      return replayId ? { replayId } : null;
    }
    case "dashboard":
      return { dashboardId: match.path.dashboard_id };
    case "projectSettings":
      return { project: match.path.project_slug };
    default:
      // A list, such as `issues`, names only the organization.
      return {};
  }
}

/** Match the paths that `@sentry/api` doesn't describe. */
function otherItem(
  segments: string[],
  searchParams: URLSearchParams,
): UrlItem | null {
  const [root, second, third] = segments;
  if (root === "share" && second === "issue" && third) {
    return { shareId: third };
  }
  if (root === "feedback" && segments.length === 1) {
    const match = searchParams.get("feedbackSlug")?.match(FEEDBACK_SLUG_RE);
    return match ? { project: match[1], issueId: match[2] } : {};
  }
  const isList =
    root === "explore" && (second === "traces" || second === "replays");
  return isList || segments.length === 0 ? {} : null;
}

/**
 * The organization in a SaaS hostname such as `my-org.sentry.io`. Self-hosted
 * instances don't use this pattern.
 */
function orgFromHostname(hostname: string): string | undefined {
  const suffix = `.${DEFAULT_SENTRY_HOST}`;
  const org = hostname.endsWith(suffix)
    ? hostname.slice(0, -suffix.length)
    : "";
  // Region subdomains (us.sentry.io, de.sentry.io) are API hosts.
  return org.length > 2 ? org : undefined;
}

/**
 * Parse a Sentry web URL and extract its components.
 *
 * Recognizes these path patterns (both SaaS and self-hosted):
 * - `/organizations/{org}/issues/{id}/`
 * - `/organizations/{org}/issues/{id}/events/{eventId}/`
 * - `/organizations/{org}/share/issue/{shareId}/`
 * - `/settings/{org}/projects/{project}/`
 * - `/organizations/{org}/explore/traces/trace/{traceId}/` (canonical)
 * - `/organizations/{org}/traces/{traceId}/` (legacy)
 * - `/organizations/{org}/explore/replays/{replayId}/`
 * - `/organizations/{org}/replays/{replayId}/`
 * - `/organizations/{org}/dashboard/{id}/`
 * - `/organizations/{org}/feedback/?feedbackSlug={project}:{id}`
 * - `/organizations/{org}/`
 * - `/share/issue/{shareId}/`
 *
 * Also recognizes SaaS subdomain-style URLs:
 * - `https://{org}.sentry.io/issues/{id}/`
 * - `https://{org}.sentry.io/explore/traces/trace/{traceId}/` (canonical)
 * - `https://{org}.sentry.io/traces/{traceId}/` (legacy)
 * - `https://{org}.sentry.io/explore/replays/{replayId}/`
 * - `https://{org}.sentry.io/replays/{replayId}/`
 * - `https://{org}.sentry.io/issues/{id}/events/{eventId}/`
 * - `https://{org}.sentry.io/dashboard/{id}/`
 * - `https://{org}.sentry.io/share/issue/{shareId}/`
 * - `https://{org}.sentry.io/feedback/?feedbackSlug={project}:{id}`
 *
 * @param input - Raw string that may or may not be a URL
 * @returns Parsed components, or null if input is not a recognized Sentry URL
 */
export function parseSentryUrl(input: string): ParsedSentryUrl | null {
  // Quick reject — must look like a URL
  if (!(input.startsWith("http://") || input.startsWith("https://"))) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(input);
  } catch (error) {
    log.debug("Failed to parse URL", input, error);
    return null;
  }

  const baseUrl = `${url.protocol}//${url.host}`;
  const segments = url.pathname.split("/").filter(Boolean);
  const orgInPath = segments[0] === "organizations" ? segments[1] : undefined;
  const path = toCurrentPath(orgInPath ? segments.slice(2) : segments);

  const page = findPage(
    orgInPath ? ["organizations", orgInPath, ...path] : path,
  );
  const item = page ? pageItem(page) : otherItem(path, url.searchParams);
  if (orgInPath) {
    // Any other page still names the organization.
    return item || !page ? { baseUrl, org: orgInPath, ...item } : null;
  }
  // A project's settings have the organization in the path too.
  const org = page?.path.organization_slug ?? orgFromHostname(url.hostname);
  if (item && org) {
    return { baseUrl, org, ...item };
  }
  // A share link works without an organization.
  return item?.shareId ? { baseUrl, ...item } : null;
}

/**
 * Configure `SENTRY_URL` for self-hosted instances detected from a parsed
 * URL, with a host-scoping trust check.
 *
 * SaaS URLs proceed (credentials scoped to SaaS are valid for any sentry.io
 * subdomain). Non-SaaS URLs require the active token's host to match —
 * otherwise throws `HostScopeError`. Only `sentry auth login --url <url>`
 * establishes trust for a new non-SaaS host.
 *
 * @param baseUrl - The scheme + host extracted from the URL
 * @throws {HostScopeError} On non-SaaS URL that doesn't match the token
 */
export function applySentryUrlContext(baseUrl: string): void {
  const env = getEnv();
  // Strict SaaS check (https + default port) matches isHostTrusted
  // semantics downstream — `http://sentry.io` and `:8443` must not bypass
  // the trust check.
  if (isSaaSTrustOrigin(baseUrl)) {
    // Clear any self-hosted URL so API calls fall back to default SaaS routing.
    // env registry requires delete to truly unset; assignment coerces to string in Node.js
    delete env["SENTRY_HOST"];
    // env registry requires delete to truly unset; assignment coerces to string in Node.js
    delete env["SENTRY_URL"];
    // Pin the server to SaaS explicitly when other stored accounts could
    // claim the URL (see `shouldPinSaaSForPastedUrl`): a usable SaaS account
    // is used even when the active one is self-hosted (db/auth `getAuthRow`),
    // and org-based selection only considers SaaS accounts, so the URL can't
    // route to a self-hosted account sharing the org slug or id — even when
    // the SaaS login is logged out (the request then fails to authenticate).
    // Checks stored accounts only: reading the active token host would
    // snapshot an env token's host (as SaaS, now that the URL is cleared).
    if (shouldPinSaaSForPastedUrl()) {
      env["SENTRY_URL"] = DEFAULT_SENTRY_URL;
      // The pin is the user's choice even when `defaults.url` is already
      // SaaS: otherwise it would still read as the persisted default, which
      // org-based selection lets yield to a self-hosted account.
      clearPersistedDefaultUrl();
    }
    return;
  }

  // A stored account on this server is used for it (see db/auth `getAuthRow`).
  const tokenHost = getActiveTokenHost();
  if (
    !(
      (tokenHost && isHostTrusted(baseUrl, tokenHost)) ||
      hasStoredAccountForHost(baseUrl)
    )
  ) {
    throw new HostScopeError("URL argument", baseUrl, tokenHost);
  }

  env["SENTRY_HOST"] = baseUrl;
  env["SENTRY_URL"] = baseUrl;
}
