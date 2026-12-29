import { getActiveSpan, setAttributes, setTags } from "@sentry/core";
import { z } from "zod";
import type { SentryApiService } from "../../api-client";
import { UserInputError } from "../../errors";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { formatToolCallInstruction } from "../../internal/tool-helpers/tool-call-formatting";
import {
  type ParsedSentryUrl,
  parseSentryUrl,
} from "../../internal/url-helpers";
import {
  resolveScopedOrganizationSlug,
  resolveScopedProjectSlug,
} from "../../internal/url-scope";
import {
  ParamEventId,
  ParamOrganizationSlug,
  ParamPackageNames,
  ParamTraceId,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import { isNumericId } from "../../utils/slug-validation";
import getAIConversationDetails from "./get-agent-conversation-details";
import getAlertRule from "./get-alert-rule";
import getDashboardDetails from "./get-dashboard-details";
import getInvestigation, {
  MAX_INVESTIGATION_BLOCKS,
} from "./get-investigation";
import getIssueDetails from "./get-issue-details";
import getMonitorDetails from "./get-monitor-details";
import getProfileDetails from "./get-profile-details";
import getReplayDetails from "./get-replay-details";
import getSnapshot from "./get-snapshot";
import getSnapshotImage from "./get-snapshot-image";
import getSpanDetails from "./get-span-details";
import getTraceDetails from "./get-trace-details";

/** Types with full API integration. */
export const FULLY_SUPPORTED_TYPES = [
  "issue",
  "event",
  "trace",
  "ai_conversation",
  "replay",
  "monitor",
  "snapshot",
  "dashboard",
] as const;
export type FullySupportedType = (typeof FULLY_SUPPORTED_TYPES)[number];

/** Recognized from URLs but not yet fully supported -- return guidance messages. */
export type RecognizedType = "release";

/** All resource types. */
export type ResolvedResourceType =
  | FullySupportedType
  | RecognizedType
  | "investigation"
  | "profile"
  | "span"
  | "metric_alert"
  | "alert";

export interface ResolvedResourceParams {
  type: ResolvedResourceType;
  organizationSlug: string;
  // Issue/Event params
  issueId?: string | undefined;
  eventId?: string;
  // Trace/Span params
  traceId?: string;
  spanId?: string;
  // agent conversation params
  conversationId?: string;
  // Profile params
  projectSlugOrId?: string | undefined;
  profileId?: string | undefined;
  profilerId?: string | undefined;
  start?: string | undefined;
  end?: string | undefined;
  // Replay params
  replayId?: string;
  // Monitor params
  monitorSlug?: string;
  // Release params
  releaseVersion?: string;
  // Snapshot params
  snapshotId?: string;
  selectedSnapshot?: string | undefined;
  // Dashboard params
  dashboardIdOrTitle?: string;
  // Seer investigation links (experimental)
  investigationId?: string;
  // Metric alert params
  alertRuleId?: string;
}

/**
 * Returns a field the resolver sets for the resolved resource type. Every
 * branch of `resolveResourceParams` sets the fields its type needs, so a
 * missing one is a resolver bug.
 */
function requireResolved(
  value: string | undefined,
  field: keyof ResolvedResourceParams,
): string {
  if (value === undefined) {
    throw new Error(`Resolved resource is missing \`${field}\`.`);
  }
  return value;
}

// Issue short IDs (PROJECT-123) and numeric issue IDs. Only used to infer a
// missing resourceType, so other resource IDs keep requiring an explicit type.
const ISSUE_ID_PATTERN = /^(?:\d+|[A-Z0-9_.]+(?:-[A-Z0-9_.]+)*-[A-Z0-9]+)$/;

// Sentry pages that are lists or searches rather than one resource.
const UNSUPPORTED_URL_GUIDANCE: Array<
  [pattern: RegExp, message: string, requiredTool?: string]
> = [
  [
    /(^|\/)api\/0\//,
    "This is a Sentry API URL. Pass the Sentry web URL for the resource instead, or use `resourceType` with `resourceId`.",
  ],
  [
    /(^|\/)issues\/?$/,
    "This is an issue list URL, not a single issue. Use `search_issues` to list issues, or pass a URL for one issue such as https://my-org.sentry.io/issues/PROJECT-123/.",
  ],
  [
    /^(?:organizations\/[^/]+\/)?seer\/investigations$/,
    "This URL lists Seer investigations. Use `find_investigations` to search them, or pass a link to a single investigation.",
    "find_investigations",
  ],
  [
    /(^|\/)alerts\//,
    "Alert URLs are not supported here. Use `find_alert_rules` to list alert rules, or `get_alert_rule` for one rule.",
  ],
  [
    /(^|\/)explore\/logs\/?$/,
    "This is a logs search URL. Use `search_logs` to query logs.",
  ],
  [
    /(^|\/)(explore\/traces|performance|traces)\/?$/,
    "This is a trace search URL. Use `search_traces` to query traces, or pass a URL for one trace.",
  ],
];

function getUnsupportedUrlGuidance(
  url: string,
  availableToolNames?: ReadonlySet<string>,
): string | undefined {
  let pathname: string;
  try {
    pathname = new URL(url).pathname.replace(/^\/+|\/+$/g, "");
  } catch {
    return undefined;
  }
  return UNSUPPORTED_URL_GUIDANCE.find(
    ([pattern, , requiredTool]) =>
      pattern.test(pathname) &&
      (!requiredTool || availableToolNames?.has(requiredTool)),
  )?.[1];
}

export function resolveResourceParams(params: {
  url?: string | null | undefined;
  resourceType?: string | null | undefined;
  resourceId?: string | null | undefined;
  organizationSlug?: string | null | undefined;
  projectSlug?: string | null | undefined;
  availableToolNames?: ServerContext["availableToolNames"];
}): ResolvedResourceParams {
  if (params.url) {
    const parsed = parseSentryUrl(params.url);
    return resolveFromParsedUrl(parsed, { ...params, url: params.url });
  }

  if (!params.resourceType) {
    if (params.resourceId && ISSUE_ID_PATTERN.test(params.resourceId)) {
      return resolveResourceParams({ ...params, resourceType: "issue" });
    }
    throw new UserInputError(
      "Either `url` or `resourceType` must be provided. " +
        "Pass a `url` to auto-detect the resource type, or specify `resourceType` with `resourceId`.",
    );
  }

  if (
    !FULLY_SUPPORTED_TYPES.includes(params.resourceType as FullySupportedType)
  ) {
    throw new UserInputError(
      `Invalid resourceType: ${params.resourceType}. ` +
        `Supported types: ${FULLY_SUPPORTED_TYPES.join(", ")}`,
    );
  }

  if (!params.organizationSlug) {
    throw new UserInputError(
      "`organizationSlug` is required when not using a URL.",
    );
  }

  const resourceType = params.resourceType as FullySupportedType;
  const organizationSlug = params.organizationSlug;

  if (!params.resourceId) {
    throw new UserInputError("`resourceId` is required when not using a URL.");
  }

  const resourceId = params.resourceId;

  switch (resourceType) {
    case "issue":
      return {
        type: "issue",
        organizationSlug,
        issueId: resourceId.toUpperCase(),
      };

    case "event":
      return {
        type: "event",
        organizationSlug,
        eventId: resourceId,
      };

    case "trace": {
      // getTraceDetails.handler runs without its input schema.
      const traceId = ParamTraceId.safeParse(resourceId);
      if (!traceId.success) {
        throw new UserInputError(
          traceId.error.issues.map((issue) => issue.message).join(" "),
        );
      }
      return {
        type: "trace",
        organizationSlug,
        traceId: traceId.data,
      };
    }

    case "ai_conversation":
      return {
        type: "ai_conversation",
        organizationSlug,
        conversationId: resourceId,
      };

    case "replay":
      return {
        type: "replay",
        organizationSlug,
        replayId: resourceId,
      };

    case "monitor":
      return {
        type: "monitor",
        organizationSlug,
        monitorSlug: resourceId,
        projectSlugOrId: params.projectSlug ?? undefined,
      };

    case "snapshot":
      return {
        type: "snapshot",
        organizationSlug,
        snapshotId: resourceId,
      };

    case "dashboard":
      return {
        type: "dashboard",
        organizationSlug,
        dashboardIdOrTitle: resourceId,
      };
  }
}

/**
 * When resourceType is provided alongside a URL, it can override a span-focused
 * trace URL to fetch the full trace.
 */
function resolveFromParsedUrl(
  parsed: ParsedSentryUrl,
  params: {
    url: string;
    resourceType?: string | null | undefined;
    organizationSlug?: string | null | undefined;
    projectSlug?: string | null | undefined;
    availableToolNames?: ServerContext["availableToolNames"];
  },
): ResolvedResourceParams {
  const detectedType: ResolvedResourceType | "unknown" =
    parsed.type === "trace" && parsed.spanId ? "span" : parsed.type;
  const organizationSlug = resolveScopedOrganizationSlug({
    resourceLabel: "Sentry resource",
    scopedOrganizationSlug: params.organizationSlug,
    urlOrganizationSlug: parsed.organizationSlug,
  });

  if (detectedType === "unknown") {
    if (parsed.transaction) {
      throw new UserInputError(
        `Detected a performance summary URL for transaction "${parsed.transaction}". Use \`search_traces\` to find traces and performance data for this transaction.`,
      );
    }
    const guidance = getUnsupportedUrlGuidance(
      params.url,
      params.availableToolNames,
    );
    if (guidance) {
      throw new UserInputError(guidance);
    }
    throw new UserInputError(
      "Could not determine resource type from URL. " +
        "Supported URL patterns: issues, events, traces, agent conversations, profiles, replays, monitors, alerts, metric alerts, dashboards, and releases.",
    );
  }

  if (params.resourceType && params.resourceType !== detectedType) {
    if (params.resourceType === "trace" && detectedType === "span") {
      if (!parsed.traceId) {
        throw new UserInputError("Could not extract trace ID from URL.");
      }
      return {
        type: "trace",
        organizationSlug,
        traceId: parsed.traceId,
      };
    }
    throw new UserInputError(
      `Cannot override URL type with resourceType '${params.resourceType}'. Only 'trace' on a span URL can be used as a resourceType override with a URL.`,
    );
  }

  switch (detectedType) {
    case "issue":
      if (!parsed.issueId) {
        throw new UserInputError("Could not extract issue ID from URL.");
      }
      return {
        type: "issue",
        organizationSlug,
        issueId: parsed.issueId,
      };

    case "event":
      if (!parsed.eventId) {
        throw new UserInputError("Could not extract event ID from URL.");
      }
      return {
        type: "event",
        organizationSlug,
        issueId: parsed.issueId,
        eventId: parsed.eventId,
      };

    case "trace":
      if (!parsed.traceId) {
        throw new UserInputError("Could not extract trace ID from URL.");
      }
      return {
        type: "trace",
        organizationSlug,
        traceId: parsed.traceId,
      };

    case "span":
      if (!parsed.traceId || !parsed.spanId) {
        throw new UserInputError(
          "Could not extract trace ID and span ID from URL.",
        );
      }
      return {
        type: "span",
        organizationSlug,
        traceId: parsed.traceId,
        spanId: parsed.spanId,
      };

    case "ai_conversation":
      if (!parsed.conversationId) {
        throw new UserInputError(
          "Could not extract agent conversation ID from URL.",
        );
      }
      return {
        type: "ai_conversation",
        organizationSlug,
        conversationId: parsed.conversationId,
        projectSlugOrId: parsed.projectSlugOrId,
        start: parsed.start,
        end: parsed.end,
      };

    case "profile":
      if (!parsed.projectSlugOrId) {
        throw new UserInputError(
          "Could not extract project slug from profile URL.",
        );
      }
      return {
        type: "profile",
        organizationSlug,
        projectSlugOrId: resolveScopedProjectSlug({
          resourceLabel: "Profile",
          scopedProjectSlug: params.projectSlug,
          urlProjectSlug: parsed.projectSlugOrId,
        }),
        profileId: parsed.profileId,
        profilerId: parsed.profilerId,
        start: parsed.start,
        end: parsed.end,
      };

    case "replay":
      if (!parsed.replayId) {
        throw new UserInputError("Could not extract replay ID from URL.");
      }
      return {
        type: "replay",
        organizationSlug,
        replayId: parsed.replayId,
      };

    case "monitor":
      if (!parsed.monitorSlug) {
        throw new UserInputError("Could not extract monitor slug from URL.");
      }
      return {
        type: "monitor",
        organizationSlug,
        monitorSlug: parsed.monitorSlug,
        projectSlugOrId: parsed.projectSlugOrId
          ? isNumericId(parsed.projectSlugOrId)
            ? parsed.projectSlugOrId
            : resolveScopedProjectSlug({
                resourceLabel: "Monitor",
                scopedProjectSlug: params.projectSlug,
                urlProjectSlug: parsed.projectSlugOrId,
              })
          : undefined,
      };

    case "release":
      if (!parsed.releaseVersion) {
        throw new UserInputError("Could not extract release version from URL.");
      }
      return {
        type: "release",
        organizationSlug,
        releaseVersion: parsed.releaseVersion,
      };

    case "snapshot":
      if (!parsed.snapshotId) {
        throw new UserInputError("Could not extract snapshot ID from URL.");
      }
      return {
        type: "snapshot",
        organizationSlug,
        snapshotId: parsed.snapshotId,
        selectedSnapshot: parsed.selectedSnapshot,
      };

    case "investigation":
      if (!parsed.investigationId) {
        throw new UserInputError(
          "Could not extract investigation ID from URL.",
        );
      }
      return {
        type: "investigation",
        organizationSlug,
        investigationId: parsed.investigationId,
      };

    case "dashboard":
      if (!parsed.dashboardId) {
        throw new UserInputError("Could not extract dashboard ID from URL.");
      }
      return {
        type: "dashboard",
        organizationSlug,
        dashboardIdOrTitle: parsed.dashboardId,
      };

    case "metric_alert":
      if (!parsed.alertRuleId) {
        throw new UserInputError("Could not extract alert rule ID from URL.");
      }
      return {
        type: "metric_alert",
        organizationSlug,
        alertRuleId: parsed.alertRuleId,
      };

    case "alert":
      if (!parsed.alertRuleId) {
        throw new UserInputError("Could not extract alert ID from URL.");
      }
      return {
        type: "alert",
        organizationSlug,
        alertRuleId: parsed.alertRuleId,
      };
  }
}

function assertCatalogToolAvailable(
  context: ServerContext,
  toolName: string,
  resourceLabel: string,
) {
  if (!isToolAvailable(toolName, context.availableToolNames)) {
    throw new UserInputError(
      `${resourceLabel} resources require inspect access. Enable inspect tools or call ${toolName} in a session where it is available.`,
    );
  }
}

function isToolAvailable(
  toolName: string,
  availableToolNames?: ReadonlySet<string>,
): boolean {
  return !availableToolNames || availableToolNames.has(toolName);
}

function generateUnsupportedResourceMessage(
  resolved: ResolvedResourceParams,
  apiService: SentryApiService,
  experimentalMode: boolean,
  availableToolNames?: ReadonlySet<string>,
  directToolNames?: ReadonlySet<string>,
): string {
  const { type, organizationSlug } = resolved;

  switch (type) {
    case "release": {
      const releaseUrl = apiService.getReleaseUrl(
        organizationSlug,
        resolved.releaseVersion ?? "",
      );
      const findReleasesInstruction = formatToolCallInstruction({
        toolName: "find_releases",
        arguments: { organizationSlug },
        experimentalMode,
        availableToolNames,
        directToolNames,
        fallbackInstruction: "Release listing is not available in this session",
        purpose: "to list releases and their details",
      });
      return [
        "# Release Detected",
        "",
        `**Organization**: ${organizationSlug}`,
        `**Release**: ${resolved.releaseVersion}`,
        "",
        "To get release information:",
        "",
        `- **View in Sentry**: [Open Release](${releaseUrl})`,
        `- **Find releases**: ${findReleasesInstruction}`,
        `- **Search issues**: Use \`search_issues\` with query \`release:${resolved.releaseVersion}\` to find issues in this release`,
      ].join("\n");
    }

    default:
      // This should never happen due to TypeScript exhaustiveness
      return `Unsupported resource type: ${type}`;
  }
}

export default defineTool({
  name: "get_sentry_resource",
  title: "Get Sentry Resource",
  access: ["inspect", "triage", "seer"],
  requiredScopes: ["event:read", "project:read"],

  description: ({ availableToolNames }) => {
    // Advertise delegated resources only when the session can read them.
    const resources = [
      "issues",
      "events",
      "traces",
      "spans",
      "agent conversations",
      "replays",
      ...(isToolAvailable("get_monitor_details", availableToolNames)
        ? ["monitors"]
        : []),
      ...(isToolAvailable("get_alert_rule", availableToolNames)
        ? ["alerts", "metric alerts"]
        : []),
      ...(isToolAvailable("get_dashboard_details", availableToolNames)
        ? ["dashboards"]
        : []),
      ...(availableToolNames?.has(getInvestigation.name)
        ? [`Seer investigations (first ${MAX_INVESTIGATION_BLOCKS} blocks)`]
        : []),
      "preprod snapshots",
    ];
    const conversationLine = isToolAvailable(
      "search_agent_conversations",
      availableToolNames,
    )
      ? " To list agent conversations, use search_agent_conversations."
      : "";
    return `Fetch a Sentry resource by URL or ID: ${resources.join(", ")}, and snapshot images. Start here for any Sentry URL or issue, event, trace, or replay ID; the type is detected from the URL.${conversationLine}`;
  },

  inputSchema: {
    url: z
      .string()
      .url()
      .optional()
      .describe("A Sentry URL. The resource type is detected from it."),

    resourceType: z
      .enum([
        "issue",
        "event",
        "trace",
        "ai_conversation",
        "replay",
        "monitor",
        "snapshot",
        "dashboard",
      ])
      .optional()
      .describe(
        "Required without a URL. With a URL, `trace` widens a span URL to its whole trace. `ai_conversation` is a gen_ai.conversation.id; `snapshot` is a preprod snapshot.",
      ),

    resourceId: z
      .string()
      .trim()
      .optional()
      .describe(
        "The ID for the resource type: issue short ID (e.g. `PROJECT-123`), event, trace, replay, or conversation ID, monitor slug, dashboard ID or exact title, or snapshot artifact ID. Required without a URL.",
      ),

    organizationSlug: ParamOrganizationSlug.optional(),
    packageNames: ParamPackageNames.optional().describe(
      "Exact, case-sensitive package names recorded on the event. Returns their versions. Only for an event URL or the `event` type.",
    ),

    // Undocumented aliases for keys models often send instead of
    // url/resourceId. Kept without descriptions to keep the schema small.
    issueUrl: z.string().trim().optional(),
    resourceUrl: z.string().trim().optional(),
    issueId: z.string().trim().optional(),
    id: z.string().trim().optional(),
  },

  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },

  async handler(params, context: ServerContext) {
    const url = params.url ?? params.issueUrl ?? params.resourceUrl;
    const resolved = resolveResourceParams({
      url,
      resourceType:
        params.resourceType ?? (!url && params.issueId ? "issue" : undefined),
      resourceId: params.resourceId ?? params.issueId ?? params.id,
      organizationSlug:
        params.organizationSlug ?? context.constraints.organizationSlug,
      projectSlug: context.constraints.projectSlug,
      availableToolNames: context.availableToolNames,
    });

    if (
      params.packageNames &&
      (resolved.type !== "event" ||
        !ParamEventId.safeParse(resolved.eventId).success)
    ) {
      // oxlint-disable-next-line toolkit/no-handler-input-checks -- the resource type comes from the URL; only events take packageNames
      throw new UserInputError(
        "`packageNames` requires an event URL or resourceType='event' with a 32-character hexadecimal event ID.",
      );
    }

    const resourceContext = { "resource.type": resolved.type };
    setTags(resourceContext);
    setAttributes(resourceContext);
    setTargetTagsAndAttributes({
      organizationSlug: resolved.organizationSlug,
      spanId: resolved.spanId,
    });

    getActiveSpan()?.setAttribute("app.resource.type", resolved.type);

    // Recognized but not yet fully supported types return guidance messages
    if (resolved.type === "release") {
      const apiService = apiServiceFromContext(context, {
        regionUrl: context.constraints.regionUrl ?? undefined,
      });
      return generateUnsupportedResourceMessage(
        resolved,
        apiService,
        context.experimentalMode ?? false,
        context.availableToolNames,
        context.directToolNames,
      );
    }

    switch (resolved.type) {
      case "issue":
        return await getIssueDetails.handler(
          {
            organizationSlug: resolved.organizationSlug,
            issueId: resolved.issueId,
            regionUrl: context.constraints.regionUrl ?? null,
          },
          context,
        );

      case "event":
        return await getIssueDetails.handler(
          {
            packageNames: params.packageNames,
            organizationSlug: resolved.organizationSlug,
            issueId: resolved.issueId,
            eventId: resolved.eventId,
            regionUrl: context.constraints.regionUrl ?? null,
          },
          context,
        );

      case "trace":
        return await getTraceDetails.handler(
          {
            organizationSlug: resolved.organizationSlug,
            traceId: requireResolved(resolved.traceId, "traceId"),
            regionUrl: context.constraints.regionUrl ?? null,
          },
          context,
        );

      case "span":
        return await getSpanDetails.handler(
          {
            organizationSlug: resolved.organizationSlug,
            traceId: requireResolved(resolved.traceId, "traceId"),
            spanId: requireResolved(resolved.spanId, "spanId"),
            regionUrl: context.constraints.regionUrl ?? null,
          },
          context,
        );

      case "ai_conversation":
        return await getAIConversationDetails.handler(
          {
            organizationSlug: resolved.organizationSlug,
            conversationId: requireResolved(
              resolved.conversationId,
              "conversationId",
            ),
            project: resolved.projectSlugOrId,
            start: resolved.start,
            end: resolved.end,
            regionUrl: context.constraints.regionUrl ?? undefined,
          },
          context,
        );

      case "replay":
        return await getReplayDetails.handler(
          {
            replayUrl: url,
            organizationSlug: resolved.organizationSlug,
            replayId: resolved.replayId,
            regionUrl: context.constraints.regionUrl ?? undefined,
          },
          context,
        );

      case "monitor":
        assertCatalogToolAvailable(context, "get_monitor_details", "Monitor");
        return await getMonitorDetails.handler(
          {
            organizationSlug: resolved.organizationSlug,
            projectSlugOrId: resolved.projectSlugOrId ?? null,
            monitorSlug: requireResolved(resolved.monitorSlug, "monitorSlug"),
            regionUrl: context.constraints.regionUrl ?? null,
            environment: null,
            period: "24h",
            start: null,
            end: null,
            checkInLimit: 10,
            includeStats: true,
            rollupSeconds: null,
          },
          context,
        );

      case "profile":
        return await getProfileDetails.handler(
          {
            profileUrl: url,
            organizationSlug: resolved.organizationSlug,
            projectSlugOrId: resolved.projectSlugOrId,
            profileId: resolved.profileId,
            profilerId: resolved.profilerId,
            start: resolved.start,
            end: resolved.end,
            regionUrl: context.constraints.regionUrl ?? null,
            focusOnUserCode: true,
          },
          context,
        );

      case "investigation":
        // Experimental tools require explicit availability, even for pasted URLs.
        if (!context.availableToolNames?.has(getInvestigation.name)) {
          throw new UserInputError(
            "Reading investigations requires experimental mode with inspect or seer enabled and no project restriction.",
          );
        }
        return await getInvestigation.handler(
          {
            organizationSlug: resolved.organizationSlug,
            investigationId: requireResolved(
              resolved.investigationId,
              "investigationId",
            ),
            regionUrl: context.constraints.regionUrl ?? null,
          },
          context,
        );

      case "dashboard":
        assertCatalogToolAvailable(
          context,
          "get_dashboard_details",
          "Dashboard",
        );
        return await getDashboardDetails.handler(
          {
            organizationSlug: resolved.organizationSlug,
            dashboardIdOrTitle: requireResolved(
              resolved.dashboardIdOrTitle,
              "dashboardIdOrTitle",
            ),
            regionUrl: context.constraints.regionUrl ?? null,
          },
          context,
        );

      case "alert":
        assertCatalogToolAvailable(context, "get_alert_rule", "Alert");
        return await getAlertRule.handler(
          {
            organizationSlug: resolved.organizationSlug,
            regionUrl: context.constraints.regionUrl ?? null,
            kind: "issue",
            projectSlug: null,
            ruleIdOrName: requireResolved(resolved.alertRuleId, "alertRuleId"),
          },
          context,
        );

      case "metric_alert":
        assertCatalogToolAvailable(context, "get_alert_rule", "Metric alert");
        return await getAlertRule.handler(
          {
            organizationSlug: resolved.organizationSlug,
            regionUrl: context.constraints.regionUrl ?? null,
            kind: "metric",
            projectSlug: null,
            ruleIdOrName: requireResolved(resolved.alertRuleId, "alertRuleId"),
          },
          context,
        );

      case "snapshot":
        if (resolved.selectedSnapshot) {
          return await getSnapshotImage.handler(
            {
              organizationSlug: resolved.organizationSlug,
              snapshotId: requireResolved(resolved.snapshotId, "snapshotId"),
              imageIdentifier: resolved.selectedSnapshot,
              imageResolution: "preview",
              regionUrl: context.constraints.regionUrl ?? null,
            },
            context,
          );
        }

        return await getSnapshot.handler(
          {
            organizationSlug: resolved.organizationSlug,
            snapshotId: requireResolved(resolved.snapshotId, "snapshotId"),
            showUnmodified: false,
            regionUrl: context.constraints.regionUrl ?? null,
          },
          context,
        );

      default: {
        const _exhaustiveCheck: never = resolved.type;
        throw new Error(`Unhandled resource type: ${_exhaustiveCheck}`);
      }
    }
  },
});
