import { z } from "zod";
import { ApiValidationError } from "../../api-client/index";
import { UserInputError } from "../../errors";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamOrganizationSlug,
  ParamProjectSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import { assertProjectRefWithinConstraint } from "./support/project-constraints";
import {
  ParamUptimeHeaders,
  ParamUptimeHttpMethod,
  ParamUptimeIntervalSeconds,
  ParamUptimeMonitorStatus,
  ParamUptimeOwner,
  ParamUptimeTimeoutMs,
  toUptimeHeaderPairs,
  toUptimeMonitorSummary,
  UPTIME_SEAT_REMEDY,
  uptimeMonitorSummarySchema,
} from "./support/uptime-monitors";
import { omitUndefined } from "../../internal/type-guards";

export const updateUptimeMonitorOutputSchema = z.object({
  monitor: uptimeMonitorSummarySchema,
});

const seatErrorSchema = z.object({ status: z.array(z.string()).min(1) });

// The API client only keeps a field error's body as raw text in `detail`.
function getSeatErrorReason(error: unknown): string | undefined {
  if (!(error instanceof ApiValidationError) || !error.detail) {
    return undefined;
  }
  try {
    const parsed = seatErrorSchema.safeParse(JSON.parse(error.detail));
    return parsed.success ? parsed.data.status[0] : undefined;
  } catch {
    return undefined;
  }
}

function hasDefinedUpdate(
  value: unknown,
): value is Exclude<typeof value, undefined> {
  return value !== undefined;
}

export default defineTool({
  name: "update_uptime_monitor",
  title: "Update Uptime Monitor",
  access: ["project-management"],
  requiredScopes: ["project:write"],
  description: [
    "Update a Sentry uptime monitor: URL, interval, timeout, HTTP method, headers, body, status, owner, environment, or failure thresholds. Omitted fields other than status stay unchanged.",
    "Scheduled jobs (cron): find_monitors. Metric thresholds: find_metric_monitors.",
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
    name: z.string().trim().min(1).max(128).optional(),
    url: z.string().url().max(255).optional(),
    intervalSeconds: ParamUptimeIntervalSeconds.optional(),
    timeoutMs: ParamUptimeTimeoutMs.optional(),
    method: ParamUptimeHttpMethod.optional(),
    headers: ParamUptimeHeaders.optional(),
    body: z
      .string()
      .nullable()
      .optional()
      .describe("Request body. Null clears it."),
    status: ParamUptimeMonitorStatus.optional().describe(
      "`disabled` stops checks and frees its seat. Omitting it enables a disabled monitor; pass `disabled` to keep one off.",
    ),
    owner: ParamUptimeOwner.nullable()
      .optional()
      .describe("Owner as `user:ID` or `team:ID`. Null clears it."),
    environment: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .nullable()
      .optional()
      .describe("Environment name. Null clears it."),
    traceSampling: z.boolean().optional(),
    responseCaptureEnabled: z.boolean().optional(),
    recoveryThreshold: z.number().int().min(1).optional(),
    downtimeThreshold: z.number().int().min(1).optional(),
  },
  undo: "self",
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  outputSchema: updateUptimeMonitorOutputSchema,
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

    // omitted = unchanged; explicit null clears owner/environment/body.
    const hasUpdate =
      hasDefinedUpdate(params.name) ||
      hasDefinedUpdate(params.url) ||
      hasDefinedUpdate(params.intervalSeconds) ||
      hasDefinedUpdate(params.timeoutMs) ||
      hasDefinedUpdate(params.method) ||
      hasDefinedUpdate(params.headers) ||
      hasDefinedUpdate(params.body) ||
      hasDefinedUpdate(params.status) ||
      hasDefinedUpdate(params.owner) ||
      hasDefinedUpdate(params.environment) ||
      hasDefinedUpdate(params.traceSampling) ||
      hasDefinedUpdate(params.responseCaptureEnabled) ||
      hasDefinedUpdate(params.recoveryThreshold) ||
      hasDefinedUpdate(params.downtimeThreshold);

    if (!hasUpdate) {
      // oxlint-disable-next-line toolkit/no-handler-input-checks -- Sentry's partial PUT accepts {} as a no-op write with an audit entry
      throw new UserInputError(
        "Provide at least one field to update on the uptime monitor.",
      );
    }

    const monitor = await apiService
      .updateUptimeMonitor(
        omitUndefined({
          organizationSlug,
          projectSlug: params.projectSlug,
          uptimeMonitorId: params.uptimeMonitorId,
          name: params.name,
          url: params.url,
          intervalSeconds: params.intervalSeconds,
          timeoutMs: params.timeoutMs,
          method: params.method,
          headers: params.headers && toUptimeHeaderPairs(params.headers),
          body: params.body,
          status: params.status,
          owner: params.owner,
          environment: params.environment,
          traceSampling: params.traceSampling,
          responseCaptureEnabled: params.responseCaptureEnabled,
          recoveryThreshold: params.recoveryThreshold,
          downtimeThreshold: params.downtimeThreshold,
        }),
      )
      .catch((error: unknown) => {
        const reason = getSeatErrorReason(error);
        if (reason && params.status === "active") {
          throw new UserInputError(
            `Could not enable this uptime monitor: ${reason}. The monitor is still disabled. Do not retry until ${UPTIME_SEAT_REMEDY}.`,
            { cause: error },
          );
        }
        // Sentry re-enables a disabled monitor on any update that omits status.
        if (reason) {
          throw new UserInputError(
            `Could not update this uptime monitor: ${reason}. It is disabled, and an update without \`status\` tries to enable it. Retry with \`status: "disabled"\` to keep it off.`,
            { cause: error },
          );
        }
        throw error;
      });

    return structuredResult({
      monitor: toUptimeMonitorSummary(
        monitor,
        apiService.getUptimeMonitorUrl(organizationSlug, monitor.id),
      ),
    });
  },
});
