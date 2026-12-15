/**
 * Dashboard write endpoints. Like the `@sentry/api` endpoint wrappers, each
 * takes the target that `SentryApiService` sends to.
 *
 * Checked against getsentry/sentry:
 * - `src/sentry/dashboards/endpoints/organization_dashboards.py`
 * - `src/sentry/dashboards/endpoints/organization_dashboard_details.py`
 */
import { apiPath, type ApiTarget } from "@sentry/api/client";
import { DashboardSchema } from "../schema";
import type { Dashboard, DashboardWrite } from "./types";

export async function createDashboard(
  { core, origin }: ApiTarget,
  {
    organizationSlug,
    body,
  }: { organizationSlug: string; body: DashboardWrite },
): Promise<Dashboard> {
  const response = await core.requestJson(
    origin,
    apiPath`/organizations/${organizationSlug}/dashboards/`,
    { method: "POST", body: JSON.stringify(body) },
  );
  return DashboardSchema.parse(response);
}

/** Replaces the widget list: existing widgets left out of `body.widgets` are deleted. */
export async function updateDashboard(
  { core, origin }: ApiTarget,
  {
    organizationSlug,
    dashboardId,
    body,
  }: { organizationSlug: string; dashboardId: string; body: DashboardWrite },
): Promise<Dashboard> {
  const response = await core.requestJson(
    origin,
    apiPath`/organizations/${organizationSlug}/dashboards/${dashboardId}/`,
    { method: "PUT", body: JSON.stringify(body) },
  );
  return DashboardSchema.parse(response);
}

export async function deleteDashboard(
  { core, origin }: ApiTarget,
  {
    organizationSlug,
    dashboardId,
  }: { organizationSlug: string; dashboardId: string },
): Promise<void> {
  await core.request(
    origin,
    apiPath`/organizations/${organizationSlug}/dashboards/${dashboardId}/`,
    { method: "DELETE" },
  );
}
