/**
 * Sentry URL Utilities
 *
 * Utilities for constructing Sentry web URLs.
 * Supports self-hosted instances via SENTRY_URL environment variable.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { isSentryHost } from "@sentry/toolkit-core/sentry-host";
import {
  DEFAULT_SENTRY_URL,
  getConfiguredSentryUrl,
  normalizeUrl,
} from "./constants.js";

const HTTP_URL_RE = /^https?:\/\//i;
const TRAILING_SLASHES_RE = /\/+$/;
const scopedBaseUrl = new AsyncLocalStorage<string>();

/** Render one web URL against the same credential host used for API calls. */
export function withSentryBaseUrl<T>(baseUrl: string, build: () => T): T {
  return scopedBaseUrl.run(baseUrl, build);
}

/**
 * Get the Sentry web base URL.
 * Supports self-hosted instances via SENTRY_URL env var.
 */
export function getSentryBaseUrl(): string {
  return (
    scopedBaseUrl.getStore() ?? getConfiguredSentryUrl() ?? DEFAULT_SENTRY_URL
  );
}

/**
 * Build the org-scoped base URL using the subdomain pattern.
 * E.g. "https://sentry.io" + "my-org" → "https://my-org.sentry.io"
 *
 * @param orgSlug - Organization slug
 * @returns Origin URL with org as subdomain
 */
export function getOrgBaseUrl(orgSlug: string): string {
  const base = getSentryBaseUrl();
  if (!isSentrySaasUrl(base)) {
    return base;
  }
  const parsed = new URL(base);
  parsed.hostname = `${orgSlug}.${parsed.hostname}`;
  return parsed.origin;
}

/**
 * Whether the CLI is currently pointed at Sentry SaaS (sentry.io).
 *
 * Resolves the configured base URL (env `SENTRY_HOST`/`SENTRY_URL`, else the
 * default SaaS URL) and applies the hostname-only {@link isSentrySaasUrl}
 * check. Intended for routing/UX decisions (e.g. choosing a SaaS-only default),
 * NOT for credential-trust decisions — use the shared
 * `@sentry/toolkit-core/sentry-origin` helper for those.
 *
 * @returns true when the active base URL is sentry.io or a subdomain of it
 */
export function isSaaS(): boolean {
  return isSentrySaasUrl(getSentryBaseUrl());
}

/**
 * Check if a URL is a Sentry SaaS domain (hostname check only).
 *
 * Used for routing decisions: which URLs are multi-region-eligible, which
 * are self-hosted, whether telemetry should route to SaaS, etc. Matches
 * on hostname alone — scheme and port are NOT checked, so this accepts
 * e.g. `http://sentry.io` and `https://sentry.io:8443` even though those
 * aren't legitimate production SaaS addresses. That's intentional for
 * routing (test harnesses occasionally use these).
 *
 * For TRUST decisions (deciding whether a SaaS-scoped token is valid for
 * a given origin), use `@sentry/toolkit-core/sentry-origin`, which additionally
 * requires https scheme and default port.
 *
 * @param url - URL string to validate
 * @returns true if the hostname is sentry.io or a subdomain of sentry.io
 */
export function isSentrySaasUrl(url: string): boolean {
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    const parsed = new URL(url);
    return isSentryHost(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Normalize a URL (or fetch input) to its canonical origin
 * (`scheme://host[:port]`). Returns `undefined` for inputs that don't parse
 * as URLs. Bare hostnames are NOT accepted — use {@link normalizeUserInputToOrigin}
 * for user-supplied strings that may be bare hostnames.
 */
export function normalizeOrigin(
  input: string | URL | Request | undefined | null,
): string | undefined {
  if (input === null || input === undefined) {
    return;
  }
  let raw: string;
  if (typeof input === "string") {
    raw = input;
  } else if (input instanceof URL) {
    raw = input.href;
  } else {
    raw = input.url;
  }
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    return new URL(raw).origin;
  } catch {
    return;
  }
}

/** Normalize only credential-free HTTP(S) origins; allow root-relative URLs with a base. */
export function normalizeHttpOrigin(
  input: string | undefined | null,
  base?: string,
): string | undefined {
  if (!input) {
    return;
  }
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- malformed external URLs are rejected with undefined by design.
  try {
    const parsed = base ? new URL(input, base) : new URL(input);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password
    ) {
      return;
    }
    return parsed.origin;
  } catch {
    return;
  }
}

/** Validate an API-provided region URL while retaining an installation path. */
export function normalizeRegionBaseUrl(
  raw: string,
  responseOrigin: string,
): string | undefined {
  if (!(raw.startsWith("/") || HTTP_URL_RE.test(raw))) {
    return;
  }
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- reject malformed region metadata without making discovery fail.
  try {
    const parsed = new URL(raw, responseOrigin);
    const origin = normalizeHttpOrigin(parsed.href);
    if (!origin || parsed.search || parsed.hash) {
      return;
    }
    return `${origin}${parsed.pathname.replace(TRAILING_SLASHES_RE, "")}`;
  } catch {
    return;
  }
}

/**
 * Normalize a user-supplied string (env var, CLI flag, rc file value) to a
 * canonical origin. Accepts bare hostnames (`sentry.acme.com`) by prefixing
 * with `https://` via {@link normalizeUrl} before parsing.
 *
 * Returns `undefined` for empty/whitespace input or strings that still fail
 * to parse after the prefix.
 */
export function normalizeUserInputToOrigin(
  input: string | undefined,
): string | undefined {
  const prefixed = normalizeUrl(input);
  return prefixed ? normalizeOrigin(prefixed) : undefined;
}

/**
 * Build URL to view an organization in Sentry.
 *
 * @param orgSlug - Organization slug
 * @returns Full URL to the organization page
 */
export function buildOrgUrl(orgSlug: string): string {
  if (isSaaS()) {
    return `${getOrgBaseUrl(orgSlug)}/`;
  }
  return `${getSentryBaseUrl()}/organizations/${orgSlug}/`;
}

// Settings URLs

/**
 * Build URL to organization settings page.
 *
 * @param orgSlug - Organization slug
 * @param hash - Optional anchor hash (e.g., "hideAiFeatures")
 * @returns Full URL to the organization settings page
 */
export function buildOrgSettingsUrl(orgSlug: string, hash?: string): string {
  const url = isSaaS()
    ? `${getOrgBaseUrl(orgSlug)}/settings/`
    : `${getSentryBaseUrl()}/settings/${orgSlug}/`;
  return hash ? `${url}#${hash}` : url;
}

/**
 * Build URL to Seer settings page.
 *
 * @param orgSlug - Organization slug
 * @returns Full URL to the Seer settings page
 */
export function buildSeerSettingsUrl(orgSlug: string): string {
  if (isSaaS()) {
    return `${getOrgBaseUrl(orgSlug)}/settings/seer/`;
  }
  return `${getSentryBaseUrl()}/settings/${orgSlug}/seer/`;
}

/**
 * Build URL to the organization's repository settings page, where
 * repositories from source code integrations are added.
 *
 * @param orgSlug - Organization slug
 * @returns Full URL to the repository settings page
 */
export function buildRepositorySettingsUrl(orgSlug: string): string {
  if (isSaaS()) {
    return `${getOrgBaseUrl(orgSlug)}/settings/repos/`;
  }
  return `${getSentryBaseUrl()}/settings/${orgSlug}/repos/`;
}

/**
 * Build URL to the organization's integration directory, filtered to source
 * code integrations (GitHub, GitLab, Bitbucket, Azure DevOps). Connecting one
 * is how an org gets repositories that releases can associate commits with.
 *
 * @param orgSlug - Organization slug
 * @returns Full URL to the source code integrations directory
 */
export function buildSourceCodeIntegrationsUrl(orgSlug: string): string {
  const base = isSaaS()
    ? `${getOrgBaseUrl(orgSlug)}/settings/integrations/`
    : `${getSentryBaseUrl()}/settings/${orgSlug}/integrations/`;
  return `${base}?category=source%20code%20management`;
}

/**
 * Build URL to billing page with optional product filter.
 *
 * @param orgSlug - Organization slug
 * @param product - Optional product to highlight (e.g., "seer")
 * @returns Full URL to the billing overview page
 */
export function buildBillingUrl(orgSlug: string, product?: string): string {
  const base = isSaaS()
    ? `${getOrgBaseUrl(orgSlug)}/settings/billing/overview/`
    : `${getSentryBaseUrl()}/settings/${orgSlug}/billing/overview/`;
  return product ? `${base}?product=${product}` : base;
}

/**
 * Build URL to the billing page with the Seer auto-reload modal open.
 *
 * @param orgSlug - Organization slug
 * @param denialReason - Why Seer stopped, which the modal uses for its copy
 */
export function buildSeerAutoReloadUrl(
  orgSlug: string,
  denialReason?: string,
): string {
  const hash = denialReason
    ? `#open-seer-auto-reload-modal:${denialReason}`
    : "#open-seer-auto-reload-modal";
  return `${buildBillingUrl(orgSlug)}${hash}`;
}

// Alert URLs

/**
 * Build URL to the issue alert rules list for a project.
 *
 * @param orgSlug - Organization slug
 * @param projectSlug - Project slug
 * @returns Full URL to the issue alert rules page
 */
export function buildIssueAlertsUrl(
  orgSlug: string,
  projectSlug?: string,
): string {
  const projectFilter = projectSlug ? `?project=${projectSlug}` : "";
  if (isSaaS()) {
    return `${getOrgBaseUrl(orgSlug)}/alerts/rules/${projectFilter}`;
  }
  return `${getSentryBaseUrl()}/organizations/${orgSlug}/alerts/rules/${projectFilter}`;
}

/**
 * Build URL to the metric alert rules list for an organization.
 *
 * @param orgSlug - Organization slug
 * @returns Full URL to the metric alert rules page
 */
export function buildMetricAlertsUrl(orgSlug: string): string {
  if (isSaaS()) {
    return `${getOrgBaseUrl(orgSlug)}/alerts/metric-rules/`;
  }
  return `${getSentryBaseUrl()}/organizations/${orgSlug}/alerts/metric-rules/`;
}
