/** Credential-aware web links without importing auth into the pure URL helpers. */
import { openInBrowser } from "./browser.js";
import { serverOf } from "./org-server.js";
import { getApiBaseUrl } from "./sentry-client.js";
import {
  buildAttributeDetailsUrl as buildAttributeDetailsUrlPure,
  buildDashboardsListUrl as buildDashboardsListUrlPure,
  buildDashboardUrl as buildDashboardUrlPure,
  buildEventSearchUrl as buildEventSearchUrlPure,
  buildIssueUrl as buildIssueUrlPure,
  buildLogsUrl as buildLogsUrlPure,
  buildProjectIssuesUrl as buildProjectIssuesUrlPure,
  buildProjectUrl as buildProjectUrlPure,
  buildReleaseUrl as buildReleaseUrlPure,
  buildReplayUrl as buildReplayUrlPure,
  buildTraceUrl as buildTraceUrlPure,
} from "./sentry-page-urls.js";
import {
  buildBillingUrl as buildBillingUrlPure,
  buildIssueAlertsUrl as buildIssueAlertsUrlPure,
  buildMetricAlertsUrl as buildMetricAlertsUrlPure,
  buildOrgSettingsUrl as buildOrgSettingsUrlPure,
  buildOrgUrl as buildOrgUrlPure,
  buildRepositorySettingsUrl as buildRepositorySettingsUrlPure,
  buildSeerSettingsUrl as buildSeerSettingsUrlPure,
  buildSourceCodeIntegrationsUrl as buildSourceCodeIntegrationsUrlPure,
  getOrgBaseUrl as getOrgBaseUrlPure,
  getSentryBaseUrl as getSentryBaseUrlPure,
  isSaaS as isSaaSPure,
  withSentryBaseUrl,
} from "./sentry-urls.js";

/** Render a link on the server of `org`, or on the configured one. */
function render<T>(build: () => T, org?: string): T {
  return withSentryBaseUrl(serverOf(org).webUrl?.() ?? getApiBaseUrl(), build);
}

export function getSentryBaseUrl(): string {
  return render(getSentryBaseUrlPure);
}

export function isSaaS(): boolean {
  return render(isSaaSPure);
}

export function getOrgBaseUrl(orgSlug: string): string {
  return render(() => getOrgBaseUrlPure(orgSlug));
}

export function buildOrgUrl(orgSlug: string): string {
  return render(() => buildOrgUrlPure(orgSlug));
}

export function buildProjectUrl(orgSlug: string, projectSlug: string): string {
  return render(() => buildProjectUrlPure(orgSlug, projectSlug));
}

export function buildAttributeDetailsUrl(
  orgSlug: string,
  projectSlug: string,
  attributeType: string,
  attributeName: string,
  source: string,
): string {
  return render(() =>
    buildAttributeDetailsUrlPure(
      orgSlug,
      projectSlug,
      attributeType,
      attributeName,
      source,
    ),
  );
}

export function buildIssueUrl(orgSlug: string, issueId: string): string {
  return render(() => buildIssueUrlPure(orgSlug, issueId), orgSlug);
}

export function buildEventSearchUrl(orgSlug: string, eventId: string): string {
  return render(() => buildEventSearchUrlPure(orgSlug, eventId), orgSlug);
}

export function buildProjectIssuesUrl(
  orgSlug: string,
  projectId: string,
): string {
  return render(() => buildProjectIssuesUrlPure(orgSlug, projectId));
}

export function buildOrgSettingsUrl(orgSlug: string, hash?: string): string {
  return render(() => buildOrgSettingsUrlPure(orgSlug, hash));
}

export function buildSeerSettingsUrl(orgSlug: string): string {
  return render(() => buildSeerSettingsUrlPure(orgSlug));
}

export function buildRepositorySettingsUrl(orgSlug: string): string {
  return render(() => buildRepositorySettingsUrlPure(orgSlug));
}

export function buildSourceCodeIntegrationsUrl(orgSlug: string): string {
  return render(() => buildSourceCodeIntegrationsUrlPure(orgSlug));
}

export function buildBillingUrl(orgSlug: string, product?: string): string {
  return render(() => buildBillingUrlPure(orgSlug, product));
}

export function buildLogsUrl(orgSlug: string, logId?: string): string {
  return render(() => buildLogsUrlPure(orgSlug, logId), orgSlug);
}

export function buildReplayUrl(orgSlug: string, replayId: string): string {
  return render(() => buildReplayUrlPure(orgSlug, replayId));
}

export function buildDashboardsListUrl(orgSlug: string): string {
  return render(() => buildDashboardsListUrlPure(orgSlug));
}

export function buildDashboardUrl(
  orgSlug: string,
  dashboardId: string,
): string {
  return render(() => buildDashboardUrlPure(orgSlug, dashboardId));
}

export function buildTraceUrl(orgSlug: string, traceId: string): string {
  return render(() => buildTraceUrlPure(orgSlug, traceId), orgSlug);
}

export function buildIssueAlertsUrl(
  orgSlug: string,
  projectSlug?: string,
): string {
  return render(() => buildIssueAlertsUrlPure(orgSlug, projectSlug));
}

export function buildMetricAlertsUrl(orgSlug: string): string {
  return render(() => buildMetricAlertsUrlPure(orgSlug));
}

export function buildReleaseUrl(orgSlug: string, version: string): string {
  return render(() => buildReleaseUrlPure(orgSlug, version));
}

/**
 * Open a page of an organization. A command may not have asked the
 * organization's server anything yet, so a built-in one is found first.
 *
 * @param build - Builds the URL with one of the helpers above
 */
export async function openOrgPage(
  org: string,
  build: () => string,
  entityName: string,
): Promise<void> {
  await serverOf(org).resolveUrl?.();
  await openInBrowser(build(), entityName);
}
