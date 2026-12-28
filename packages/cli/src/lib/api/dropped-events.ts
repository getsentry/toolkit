/**
 * Dropped events API — events Sentry received but dropped before storage.
 *
 * Wraps the `events-dropped/` endpoint, which buckets dropped and accepted
 * volume by outcome and reason over a time range.
 */

import {
  type ListOrganizationEventsDroppedData,
  type ListOrganizationEventsDroppedResponse,
  listOrganizationEventsDropped,
} from "@sentry/api";
import { getOrgSdkConfig, unwrapResult } from "./infrastructure.js";
import { omitUndefined } from "../omit-undefined.js";

/** Options for {@link getDroppedEvents}. */
export type DroppedEventsOptions = {
  /** API-level dataset name. Callers resolve user-facing aliases first. */
  dataset?: ListOrganizationEventsDroppedData["query"]["dataset"];
  /** Numeric project ID or IDs. Omit to span every project the token can read. */
  projectId?: string | readonly string[] | undefined;
  /** Environment names to filter by. Omit for every environment. */
  environment?: readonly string[] | undefined;
  /** Relative time period (e.g. "24h", "7d"). Mutually exclusive with start/end. */
  statsPeriod?: string;
  /** Absolute start datetime (ISO-8601). Mutually exclusive with statsPeriod. */
  start?: string;
  /** Absolute end datetime (ISO-8601). Mutually exclusive with statsPeriod. */
  end?: string;
  /** Bucket size, such as `1h`. Omit to let Sentry pick one for the range. */
  interval?: string | undefined;
  /** Count only drops of this outcome. Accepted volume is always complete. */
  outcome?: ListOrganizationEventsDroppedData["query"]["outcome"] | undefined;
  /** Count only drops with this reason, such as `key_quota`. */
  reason?: string | undefined;
};

/**
 * Fetch dropped and accepted events for an organization, bucketed by outcome
 * and reason over the requested range. `dataset` is sent as given, so callers
 * pass the API-level name (e.g. `tracemetrics`). When no time range is given,
 * the endpoint defaults to 90d server-side.
 */
export async function getDroppedEvents(
  orgSlug: string,
  options: DroppedEventsOptions = {},
): Promise<ListOrganizationEventsDroppedResponse> {
  const config = getOrgSdkConfig();
  const result = await listOrganizationEventsDropped({
    ...config,
    path: { organization_id_or_slug: orgSlug },
    query: omitUndefined({
      dataset: options.dataset ?? "errors",
      project:
        typeof options.projectId === "string"
          ? [options.projectId]
          : options.projectId?.length
            ? [...options.projectId]
            : undefined,
      environment: options.environment?.length
        ? [...options.environment]
        : undefined,
      statsPeriod:
        options.start || options.end ? undefined : options.statsPeriod,
      start: options.start,
      end: options.end,
      interval: options.interval,
      outcome: options.outcome,
      reason: options.reason,
    }),
  });
  return unwrapResult<ListOrganizationEventsDroppedResponse>(
    result,
    "Failed to fetch dropped events",
  );
}
