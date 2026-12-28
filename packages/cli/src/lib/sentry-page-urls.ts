/**
 * Links to Sentry's web pages, with the paths from `@sentry/api`.
 *
 * Commands use the credential-aware versions in `sentry-web-urls.ts`. These
 * are apart from `sentry-urls.ts` because every startup path loads that file,
 * and none may load `@sentry/api`.
 */

import {
  buildSentryWebPath,
  type SentryWebPage,
  type SentryWebPagePath,
} from "@sentry/api/client";
import { getOrgBaseUrl, getSentryBaseUrl, isSaaS } from "./sentry-urls.js";

/**
 * Build URL to one of the web pages that `@sentry/api` knows: on SaaS on the
 * organization's subdomain, elsewhere with the organization in the path.
 */
function buildPageUrl<Page extends SentryWebPage>(
  orgSlug: string,
  page: Page,
  path: SentryWebPagePath<Page>,
): string {
  const url = isSaaS()
    ? `${getOrgBaseUrl(orgSlug)}${buildSentryWebPath(page, path)}`
    : `${getSentryBaseUrl()}${buildSentryWebPath(page, { ...path, organization_slug: orgSlug })}`;
  // `@` needs no encoding in a path, and people read `@local` in these links.
  return url.replaceAll("%40", "@");
}

/**
 * Build URL to view a project in Sentry.
 *
 * @param orgSlug - Organization slug
 * @param projectSlug - Project slug
 * @returns Full URL to the project settings page
 */
export function buildProjectUrl(orgSlug: string, projectSlug: string): string {
  return buildPageUrl(orgSlug, "projectSettings", {
    project_slug: projectSlug,
  });
}

/**
 * Build URL to an attribute's page in project settings.
 *
 * @param orgSlug - Organization slug
 * @param projectSlug - Project slug
 * @param attributeType - Attribute type, e.g. "string"
 * @param attributeName - Attribute display name (URI-encoded; may contain `/`)
 * @param source - `sentry` or `user`, to pick between same-named attributes
 * @returns Full URL to the attribute details page
 */
export function buildAttributeDetailsUrl(
  orgSlug: string,
  projectSlug: string,
  attributeType: string,
  attributeName: string,
  source: string,
): string {
  return `${buildProjectUrl(orgSlug, projectSlug)}attributes/${attributeType}/${encodeURIComponent(attributeName)}/?source=${source}`;
}

/**
 * Build URL to view an issue in Sentry.
 *
 * @param orgSlug - Organization slug
 * @param issueId - Numeric issue ID
 * @returns Full URL to the issue detail page
 */
export function buildIssueUrl(orgSlug: string, issueId: string): string {
  return buildPageUrl(orgSlug, "issue", { issue_id: issueId });
}

/**
 * Build URL to search for an event in Sentry.
 * Uses the issues search with event.id filter.
 *
 * @param orgSlug - Organization slug
 * @param eventId - Event ID (hexadecimal)
 * @returns Full URL to search results showing the event
 */
export function buildEventSearchUrl(orgSlug: string, eventId: string): string {
  return `${buildPageUrl(orgSlug, "issues", {})}?query=event.id:${eventId}`;
}

/**
 * Build URL to a project's issue stream in Sentry.
 *
 * @param orgSlug - Organization slug
 * @param projectId - Numeric project ID
 * @returns Full URL to the issues list filtered to the project
 */
export function buildProjectIssuesUrl(
  orgSlug: string,
  projectId: string,
): string {
  return `${buildPageUrl(orgSlug, "issues", {})}?project=${encodeURIComponent(projectId)}`;
}

/**
 * Build URL to the Logs explorer, optionally filtered to a specific log entry.
 *
 * @param orgSlug - Organization slug
 * @param logId - Optional log item ID to filter to
 * @returns Full URL to the Logs explorer
 */
export function buildLogsUrl(orgSlug: string, logId?: string): string {
  const base = buildPageUrl(orgSlug, "logs", {});
  return logId ? `${base}?query=sentry.item_id:${logId}` : base;
}

/**
 * Build URL to view a replay in the Replay explorer.
 *
 * @param orgSlug - Organization slug
 * @param replayId - Replay ID (32-character hex string)
 * @returns Full URL to the replay detail view
 */
export function buildReplayUrl(orgSlug: string, replayId: string): string {
  return buildPageUrl(orgSlug, "replay", { replay_id: replayId });
}

/**
 * Build URL to the dashboards list page.
 *
 * @param orgSlug - Organization slug
 * @returns Full URL to the dashboards list page
 */
export function buildDashboardsListUrl(orgSlug: string): string {
  return buildPageUrl(orgSlug, "dashboards", {});
}

/**
 * Build URL to view a specific dashboard.
 *
 * @param orgSlug - Organization slug
 * @param dashboardId - Dashboard ID
 * @returns Full URL to the dashboard view page
 */
export function buildDashboardUrl(
  orgSlug: string,
  dashboardId: string,
): string {
  return buildPageUrl(orgSlug, "dashboard", { dashboard_id: dashboardId });
}

/**
 * Build URL to view a trace in Sentry.
 *
 * @param orgSlug - Organization slug
 * @param traceId - Trace ID (32-character hex string)
 * @returns Full URL to the trace view
 */
export function buildTraceUrl(orgSlug: string, traceId: string): string {
  return buildPageUrl(orgSlug, "trace", { trace_id: traceId });
}

/**
 * Build URL to view a release in Sentry.
 *
 * @param orgSlug - Organization slug
 * @param version - Release version string
 * @returns Full URL to the release detail page
 */
export function buildReleaseUrl(orgSlug: string, version: string): string {
  return buildPageUrl(orgSlug, "release", { version });
}
