/**
 * Timeseries annotations drawn on a chart. An annotation is an external event,
 * not telemetry, that could change how much data Sentry receives, such as a
 * release, feature flag change, inbound filter change, or outage. It records
 * that the event happened, not that it caused a change.
 */
import { z } from "zod";
import { ApiClientError, type SentryApiService } from "../../../api-client";
import { ConfigurationError } from "../../../errors";
import { logIssue } from "../../../telem/logging";
import type { ChartResult } from "./schema";
import type { TimeRange } from "./series";

export const ParamIncludeAnnotations = z
  .boolean()
  .default(true)
  .describe(
    "Mark annotations on the chart: external events, not telemetry, that could change how much data Sentry receives, such as releases or feature flag changes.",
  );

/** Most annotations listed; a crowded range keeps the newest. */
const MAX_CHART_ANNOTATIONS = 100;
const MAX_DESCRIPTION_LENGTH = 200;

/**
 * The annotation scope of each charted dataset. `global` annotations belong
 * on every chart, so they are always included; without a dataset scope, a
 * chart would also get annotations meant for other datasets' charts.
 */
const DATASET_SCOPE: Record<string, string> = {
  errors: "errors",
  spans: "spans",
  logs: "logs",
  metrics: "tracemetrics",
  issuePlatform: "occurrences",
};

type ChartAnnotations = Pick<
  ChartResult,
  "annotations" | "annotationsTruncated"
>;

const NONE: ChartAnnotations = { annotations: [], annotationsTruncated: false };

/**
 * The newest annotations in a chart's range, oldest first. Annotations are
 * optional: when Sentry has none for the organization, such as without the
 * annotations feature (404), or the request fails, the chart still renders
 * without them. Only unexpected failures are reported.
 */
export async function fetchChartAnnotations({
  include,
  apiService,
  organizationSlug,
  dataset,
  projectId,
  timeRange,
}: {
  /** False returns no annotations without asking Sentry. */
  include: boolean;
  apiService: SentryApiService;
  organizationSlug: string;
  dataset: string;
  /** Numeric project ID, or `-1` for every project the user can access. */
  projectId: number;
  timeRange: TimeRange;
}): Promise<ChartAnnotations> {
  if (!include) return NONE;
  const scope = DATASET_SCOPE[dataset];
  try {
    const { annotations, nextCursor } =
      await apiService.listTimeseriesAnnotations({
        organizationSlug,
        projectId,
        scopes: scope ? [scope, "global"] : ["global"],
        limit: MAX_CHART_ANNOTATIONS,
        ...timeRange,
      });
    return {
      annotations: annotations.toReversed().map((annotation) => ({
        time: annotation.startTimestamp,
        type: annotation.annotationType,
        title: annotation.title,
        description:
          annotation.description.length > MAX_DESCRIPTION_LENGTH
            ? `${annotation.description.slice(0, MAX_DESCRIPTION_LENGTH)}…`
            : annotation.description,
      })),
      annotationsTruncated: nextCursor !== null,
    };
  } catch (error) {
    if (
      !(error instanceof ApiClientError) &&
      !(error instanceof ConfigurationError)
    ) {
      logIssue(error, {
        loggerScope: ["tools", "chart", "annotations"],
        contexts: { request: { organizationSlug, dataset, projectId } },
      });
    }
    return NONE;
  }
}
