import { ApiClientError } from "@sentry/api/client";
import { z } from "zod";
import type { SentryApiService } from "../../api-client";
import type { UptimeCheck } from "../../api-client/types";
import { ConfigurationError, UserInputError } from "../../errors";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamOrganizationSlug,
  ParamPeriod,
  ParamProjectSlug,
  ParamRegionUrl,
} from "../../schema";
import { logIssue } from "../../telem/logging";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import { formatDate } from "./support/api-formatting";
import { assertProjectRefWithinConstraint } from "./support/project-constraints";
import {
  toUptimeHeadersForOutput,
  toUptimeMonitorSummary,
  uptimeHeaderSchema,
  uptimeMonitorSummarySchema,
} from "./support/uptime-monitors";

const uptimeCheckOutputSchema = z.object({
  time: z.string().nullable(),
  status: z.string(),
  statusReason: z.string().nullable(),
  httpStatusCode: z.number().nullable(),
  durationMs: z.number().nullable(),
  region: z.string().nullable(),
  environment: z.string().nullable(),
});

export const getUptimeMonitorDetailsOutputSchema = z.object({
  monitor: uptimeMonitorSummarySchema.extend({
    headers: z
      .array(uptimeHeaderSchema)
      .describe("Configured request headers; sensitive values are redacted."),
    hasRequestBody: z
      .boolean()
      .describe(
        "Whether a request body is configured. The body is never returned.",
      ),
    assertion: z
      .unknown()
      .describe(
        "Response assertion tree as configured in Sentry, or null when none is set.",
      ),
  }),
  checks: z.array(uptimeCheckOutputSchema),
  notes: z
    .array(z.string())
    .optional()
    .describe(
      "Set when the check list is empty but Sentry's uptime summary counts checks in the same range.",
    ),
});

function toCheck(check: UptimeCheck): z.infer<typeof uptimeCheckOutputSchema> {
  return {
    time: formatDate(check.timestamp) ?? formatDate(check.scheduledCheckTime),
    status: check.checkStatus ?? "unknown",
    statusReason: check.checkStatusReason || null,
    httpStatusCode: check.httpStatusCode ?? null,
    durationMs: check.durationMs ?? null,
    region: check.regionName || check.region || null,
    environment: check.environment?.trim() || null,
  };
}

/**
 * Sentry's checks endpoint returns an empty list both when no checks ran and
 * when its query fails (project_uptime_alert_checks_index.py). The uptime
 * summary counts checks from a separate query, so a non-zero total there
 * tells the two cases apart. A failed lookup leaves the note out: the checks
 * are still the answer, and client errors (such as a self-hosted Sentry
 * without the endpoint) are expected, so only other failures are reported.
 */
async function getEmptyChecksNotes(
  apiService: SentryApiService,
  params: {
    organizationSlug: string;
    uptimeMonitorId: string;
    statsPeriod: string | undefined;
    start: string | undefined;
    end: string | undefined;
  },
): Promise<string[] | undefined> {
  let summary: Awaited<ReturnType<SentryApiService["getUptimeMonitorSummary"]>>;
  try {
    summary = await apiService.getUptimeMonitorSummary(params);
  } catch (error) {
    if (
      !apiService.signal?.aborted &&
      !(error instanceof ApiClientError) &&
      !(error instanceof ConfigurationError)
    ) {
      logIssue(error, {
        loggerScope: ["tools", "get-uptime-monitor-details", "summary"],
        contexts: {
          request: {
            organizationSlug: params.organizationSlug,
            uptimeMonitorId: params.uptimeMonitorId,
          },
        },
      });
    }
    return undefined;
  }
  if (!summary || summary.totalChecks <= 0) {
    return undefined;
  }
  return [
    `Sentry returned no check details for this range, but its uptime summary counts ${summary.totalChecks} checks (${summary.failedChecks} failed) in the same range. The monitor is running checks. Sentry could not list them, so do not report that no checks ran.`,
  ];
}

export default defineTool({
  name: "get_uptime_monitor_details",
  title: "Get Uptime Monitor Details",
  skills: ["inspect"],
  requiredScopes: ["project:read"],
  description: [
    "Get a Sentry uptime monitor: its URL, interval, thresholds, status, and recent HTTP check results (status code, duration, failures). Request bodies are never returned; sensitive headers are redacted.",
    "Scheduled jobs (cron): find_monitors. Metric thresholds: find_metric_monitors.",
    "Related issues: search_issues with uptime_rule:<id>.",
  ].join("\n"),
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    projectSlug: ParamProjectSlug,
    uptimeMonitorId: z
      .string()
      .trim()
      .min(1)
      .describe("Uptime monitor ID from find_uptime_monitors."),
    period: ParamPeriod.describe(
      "Relative time range for recent checks, such as 24h or 7d. Defaults to 24h without start and end.",
    ).optional(),
    start: z
      .string()
      .datetime()
      .describe("Absolute start time. Requires end; not with period.")
      .optional(),
    end: z
      .string()
      .datetime()
      .describe("Absolute end time. Requires start; not with period.")
      .optional(),
    checkLimit: z
      .number()
      .int()
      .positive()
      .max(50)
      .describe("Maximum recent checks to include.")
      .default(10),
  },
  outputSchema: getUptimeMonitorDetailsOutputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  async handler(params, context: ServerContext) {
    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    const organizationSlug = params.organizationSlug;
    setTargetTagsAndAttributes(params);

    assertProjectRefWithinConstraint({
      resourceLabel: "Uptime monitor",
      scopedProjectSlug: context.constraints.projectSlug,
      project: { slug: params.projectSlug },
    });

    const start = params.start;
    const end = params.end;
    const hasAbsoluteTimeRange = start !== undefined || end !== undefined;
    const requestedPeriod = params.period?.trim() || undefined;
    if (hasAbsoluteTimeRange && requestedPeriod) {
      // oxlint-disable-next-line toolkit/no-handler-input-checks -- the handler drops period when start/end are set, so Sentry never sees it
      throw new UserInputError(
        "`period` cannot be combined with `start` and `end`.",
      );
    }
    const statsPeriod = hasAbsoluteTimeRange
      ? undefined
      : (requestedPeriod ?? "24h");

    const monitor = await apiService.getUptimeMonitorDetails({
      organizationSlug,
      projectSlug: params.projectSlug,
      uptimeMonitorId: params.uptimeMonitorId,
    });
    assertProjectRefWithinConstraint({
      resourceLabel: "Uptime monitor",
      scopedProjectSlug: context.constraints.projectSlug,
      project: { slug: monitor.projectSlug },
    });

    const checks = await apiService.listUptimeMonitorChecks({
      organizationSlug,
      projectSlug: params.projectSlug,
      uptimeMonitorId: params.uptimeMonitorId,
      statsPeriod,
      start,
      end,
      limit: params.checkLimit,
    });

    const notes =
      checks.length === 0
        ? await getEmptyChecksNotes(apiService, {
            organizationSlug,
            uptimeMonitorId: params.uptimeMonitorId,
            statsPeriod,
            start,
            end,
          })
        : undefined;

    const webUrl = apiService.getUptimeMonitorUrl(organizationSlug, monitor.id);

    return structuredResult({
      monitor: {
        ...toUptimeMonitorSummary(monitor, webUrl),
        headers: toUptimeHeadersForOutput(monitor.headers),
        hasRequestBody: Boolean(monitor.body),
        assertion: monitor.assertion ?? null,
      },
      checks: checks.slice(0, params.checkLimit).map(toCheck),
      ...(notes && { notes }),
    });
  },
});
