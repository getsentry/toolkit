import {
  getColumnsAndAggregates,
  isAggregateFieldOrEquation,
} from "@sentry/toolkit-core/events-fields";
import type { RetryPolicy } from "@sentry/http";
import { sentryRetry } from "@sentry/toolkit-core/sentry-retry";
import {
  getOrganizationIssue,
  getOrganizationIssueAutofixState,
  getOrganizationIssueEvent,
  getOrganizationIssueTag,
  getOrganizationNotebook,
  listOrganizationInbox,
  listOrganizationInboxCount,
  listOrganizationIssueEvents,
  listOrganizationIssueExternalIssues,
  listOrganizationIssueIntegrations,
  listOrganizationIssueRelatedIssues,
  listOrganizationIssues,
  listOrganizationTimeseriesAnnotations,
  listProjectEventAttachments,
  listProjectMembers,
  getOrganizationDetector,
  getOrganizationWorkflow,
  listOrganizationAiConversations,
  listOrganizationDetectors,
  listOrganizationIssueActivities,
  listOrganizationTags,
  getProjectEventSourceMapDebug,
  getProjectStacktraceLink,
  getSentryAppInstallationExternalRequestOptions,
  listOrganizationSentryAppComponents,
  listOrganizationSentryAppInstallations,
  listOrganizationTraceItemAttributes,
  listOrganizationWorkflows,
  retrieveApiIndex,
  retrieveOrganizationAiConversation,
  retrieveOrganizationTraceItemAttributeDetails,
} from "@sentry/api";
import type { ListOrganizationAiConversationsData } from "@sentry/api";
import { operations } from "@sentry/api/operations";
import {
  API_BASE_PATH,
  ApiNotFoundError,
  apiPath,
  type ApiClientCore,
  type ApiRequestTransport,
  type ApiTarget,
  ApiValidationError,
  applyTimeParams,
  createApiClientCore,
  createApiError,
  createApiTransport,
  createIdempotentOperationMatcher,
  nextPageCursor,
  readJsonResponse,
  selectIdempotentWrites,
  sentryBearerHeader,
} from "@sentry/api/client";
import {
  addProjectTeam,
  createClientKey,
  createProject,
  createTeam,
  createUptimeMonitor,
  deleteMonitorEnvironment,
  deleteUptimeMonitor,
  getAuthenticatedUser,
  getDashboard,
  getEventCommitters,
  getFlamegraph,
  getLatestBaseSnapshot,
  getMonitor,
  getMonitorStats,
  getOrganization,
  getProfileChunks,
  getProject,
  getRelease,
  getReplay,
  getSnapshot,
  getSnapshotImage,
  getTrace,
  getTraceMeta,
  getTransactionProfile,
  getUptimeMonitor,
  linkProjectRepository,
  listClientKeys,
  listDashboards,
  listIssueReplayIds,
  listMonitorCheckIns,
  listMonitors,
  listOrganizations,
  listProjects,
  listProjectTeams,
  listReleaseCommits,
  listReleaseDeploys,
  listReleases,
  listRepositories,
  listTeams,
  listUptimeMonitorChecks,
  listUptimeMonitors,
  removeProjectTeam,
  searchReplays,
  updateAgenticOnboardingStatus,
  updateClientKey,
  type UpdateClientKeyParams,
  updateProject,
  updateUptimeMonitor,
  type UptimeMonitorFields,
  visitReplayRecordingSegments,
} from "@sentry/api/client/endpoints";
import { z } from "zod";
import { DEFAULT_SEARCH_ISSUES_PERIOD } from "../constants";
import { ConfigurationError } from "../errors";
import { isFreshRead } from "../internal/fresh-reads";
import { omitUndefined } from "../internal/type-guards";
import { logIssue, logWarn } from "../telem/logging";
import type { SentryProtocol } from "../types";
import {
  type EventsDataset,
  isMetricsDataset,
  isProfilesDataset,
  normalizeEventsDataset,
} from "../utils/events-datasets";
import {
  type DashboardUrlOptions,
  getAIConversationsUrl as getAIConversationsUrlUtil,
  getAIConversationUrl as getAIConversationUrlUtil,
  getContinuousProfileUrl as getContinuousProfileUrlUtil,
  getDashboardUrl as getDashboardUrlUtil,
  getExploreSavedQueriesUrl,
  getInvestigationUrl as getInvestigationUrlUtil,
  getIssueUrl as getIssueUrlUtil,
  getLogUrl as getLogUrlUtil,
  getMonitorUrl as getMonitorUrlUtil,
  getPreprodSnapshotUrl as getPreprodSnapshotUrlUtil,
  getProfileUrl as getProfileUrlUtil,
  getProfilingExplorerUrl,
  getReleaseUrl as getReleaseUrlUtil,
  getReplaysSearchUrl as getReplaysSearchUrlUtil,
  getReplayUrl as getReplayUrlUtil,
  getSeerAutoReloadUrl as getSeerAutoReloadUrlUtil,
  getTraceMetricsExploreUrl,
  getTraceUrl as getTraceUrlUtil,
  getUptimeMonitorUrl as getUptimeMonitorUrlUtil,
  isPublicSentryHost,
  type TraceMetricIdentifier,
} from "../utils/url-utils";
import {
  toExploreVisualize,
  type TimeSeriesAxis,
  type TimeSeriesQuery,
} from "../utils/time-series";
import { getUserAgent } from "../version";
import {
  createDashboard,
  deleteDashboard,
  updateDashboard,
} from "./dashboards/client";
import type {
  Dashboard,
  DashboardListItem,
  DashboardWrite,
} from "./dashboards/types";
import { fetchEveryPage } from "./pagination";
import {
  type ExploreSavedQueryWrite,
  exploreSavedQueryResponse,
} from "./explore-saved-query";
import {
  InvestigationListSchema,
  InvestigationSchema,
  type InvestigationTriggerFilter,
} from "./investigations";
import { isLegacySpeedscopeProfile } from "./types";
import {
  AgenticOnboardingRunSchema,
  AIConversationDetailsResponseSchema,
  AIConversationSummaryListSchema,
  AlertActionOptionSchema,
  AlertConditionOptionSchema,
  AlertRuleProjectScopeSchema,
  AutofixRunSchema,
  AutofixRunStateSchema,
  ClientKeyListSchema,
  ClientKeySchema,
  CommitListSchema,
  CommittersResponseSchema,
  DashboardListSchema,
  DashboardSchema,
  DeployListSchema,
  DetectorSchema,
  DroppedEventsResponseSchema,
  EventAttachmentListSchema,
  EventSchema,
  EventsTimeSeriesResponseSchema,
  ExternalIssueListSchema,
  ExternalIssueSchema,
  FlamegraphSchema,
  InboxCountSchema,
  InboxItemListSchema,
  IssueActivityListResponseSchema,
  IssueAlertRuleListSchema,
  IssueAlertRuleSchema,
  IssueCommentListSchema,
  IssueCommentSchema,
  IssueIntegrationListSchema,
  IssueListSchema,
  IssueSchema,
  IssueTagKeyListSchema,
  IssueTagValuesSchema,
  MonitorCheckInListSchema,
  MonitorListSchema,
  MonitorSchema,
  MonitorStatsSchema,
  NativeExternalIssueSchema,
  OrganizationEnvironmentListSchema,
  OrganizationListSchema,
  OrganizationSchema,
  ProfileChunkResponseSchema,
  ProjectListSchema,
  ProjectRepositoryMappingSchema,
  ProjectSchema,
  RELATED_ISSUE_TYPES,
  RelatedIssuesResponseSchema,
  ReleaseDetailsSchema,
  ReleaseListSchema,
  ReplayDetailsSchema,
  ReplayIdsByResourceSchema,
  ReplayListResponseSchema,
  ReplayRecordingSegmentPageSchema,
  RepositoryListSchema,
  SentryAppComponentListSchema,
  SentryAppExternalRequestOptionsSchema,
  SentryAppInstallationListSchema,
  serializedList,
  SourceMapDebugSchema,
  StacktraceLinkSchema,
  TagListSchema,
  TeamListSchema,
  ProjectMemberListSchema,
  TeamSchema,
  TimeseriesAnnotationListSchema,
  TraceMetaSchema,
  TraceSchema,
  TransactionProfileResponseSchema,
  UptimeCheckListSchema,
  UptimeMonitorListSchema,
  UptimeMonitorSchema,
  UptimeSummaryMapSchema,
  UserReportListSchema,
  UserSchema,
  UsageByOutcomeSchema,
} from "./schema";
import type {
  AgenticOnboardingRun,
  AgenticOnboardingStatusUpdate,
  AIConversationDetails,
  AIConversationSpanList,
  AIConversationSummary,
  AlertActionOption,
  AlertConditionOption,
  AlertRuleCreate,
  AlertRuleProjectScope,
  AlertRuleUpdate,
  AutofixRun,
  AutofixRunState,
  ClientKey,
  ClientKeyList,
  CommitList,
  CommitterList,
  DeployList,
  Detector,
  Event,
  EventAttachment,
  EventAttachmentList,
  ProjectMemberList,
  ExternalIssue,
  ExternalIssueList,
  Flamegraph,
  InboxFilters,
  InboxItemList,
  Issue,
  IssueActivityList,
  IssueAlertRule,
  IssueAlertRuleList,
  IssueComment,
  IssueCommentList,
  IssueIntegrationList,
  IssueList,
  IssueResolutionDetails,
  IssueTagKeyList,
  IssueTagValues,
  MetricMonitorCreate,
  MetricMonitorUpdate,
  Monitor,
  MonitorCheckInList,
  MonitorList,
  MonitorStats,
  NativeExternalIssue,
  OrganizationEnvironmentList,
  OrganizationList,
  ProfileChunk,
  Project,
  ProjectList,
  RelatedIssues,
  RelatedIssueType,
  ReleaseDetails,
  ReleaseList,
  ReplayDetails,
  ReplayList,
  SentryAppComponentList,
  SentryAppExternalRequestOptions,
  SentryAppInstallationList,
  SourceMapDebug,
  StacktraceLink,
  TagList,
  Team,
  TeamList,
  Trace,
  TraceMeta,
  TransactionProfile,
  LegacySpeedscopeProfile,
  UptimeCheckList,
  UptimeSummary,
  UptimeMonitor,
  UptimeMonitorList,
  User,
  UserReportList,
  UsageByOutcome,
} from "./types";

// TODO: this is shared - so ideally, for safety, it uses @sentry/core, but currently
// logger isnt exposed (or rather, it is, but its not the right logger)
// import { logger } from "@sentry/node";

const SENTRY_MCP_SEARCH_EVENTS_REFERRER = "api.mcp.search-events";

/**
 * Filters on other events in the same trace, e.g. spans whose trace also has a
 * matching log. Sentry reads them in get_additional_queries for the events and
 * events-timeseries endpoints.
 */
export type CrossEventQueries = {
  spanQuery?: string | undefined;
  logQuery?: string | undefined;
  metricQuery?: string | undefined;
};

function applyCrossEventQueries(
  queryParams: URLSearchParams,
  crossEventQueries: CrossEventQueries | undefined,
): void {
  const { spanQuery, logQuery, metricQuery } = crossEventQueries ?? {};
  if (spanQuery) queryParams.set("spanQuery", spanQuery);
  if (logQuery) queryParams.set("logQuery", logQuery);
  if (metricQuery) queryParams.set("metricQuery", metricQuery);
}

type ExplorerAggregateParams = {
  fields?: string[] | undefined;
  aggregateFunctions?: string[] | undefined;
  groupByFields?: string[] | undefined;
  timeSeries?: TimeSeriesQuery | undefined;
};

type ExplorerUrlParams = ExplorerAggregateParams & {
  organizationSlug: string;
  query: string;
  projectId?: string | undefined;
  sort?: string | undefined;
  statsPeriod?: string | undefined;
  start?: string | undefined;
  end?: string | undefined;
};

/**
 * The inbox filters that list and count share, as Sentry's query params
 * (`src/sentry/inbox/filters.py`).
 */
function inboxQuery(filters: InboxFilters) {
  return omitUndefined({
    subject_type: filters.subjectTypes,
    event_type: filters.eventTypes,
    recipient: filters.recipients,
    is_read: booleanQueryParam(filters.isRead),
    is_archived: booleanQueryParam(filters.isArchived),
  });
}

function booleanQueryParam(
  value: boolean | undefined,
): "true" | "false" | undefined {
  return value === undefined ? undefined : value ? "true" : "false";
}

function formatWorkflowNameQuery(query: string): string {
  const escapedQuery = query.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `name:"*${escapedQuery}*"`;
}

/**
 * Custom error class for Sentry API responses.
 *
 * Provides enhanced error messages for LLM consumption and handles
 * common API error scenarios with user-friendly messaging.
 *
 * @example
 * ```typescript
 * try {
 *   await apiService.listIssues({ organizationSlug: "invalid" });
 * } catch (error) {
 *   if (error instanceof ApiError) {
 *     console.log(`API Error ${error.status}: ${error.message}`);
 *   }
 * }
 * ```
 */

type RequestOptions = {
  host?: string | undefined;
  allowStatuses?: number[];
};

type AIConversationSort = NonNullable<
  NonNullable<ListOrganizationAiConversationsData["query"]>["sort"]
>;

/** `applyTimeParams`' rules and validation, for a generated operation's query. */
function timeQuery(
  statsPeriod: string | undefined,
  start: string | undefined,
  end: string | undefined,
): { statsPeriod?: string; start?: string; end?: string } {
  const params = new URLSearchParams();
  applyTimeParams(params, statsPeriod, start, end);
  return Object.fromEntries(params);
}

/**
 * Caps for automatic retries. Which statuses and methods are retried is
 * Sentry's rule in `@sentry/toolkit-core/sentry-retry`.
 *
 * Sentry's per-endpoint limits are mostly per second ("Limit is 40 requests
 * in 1 seconds"), so a 429's reset is usually under a second away and two
 * retries fit in about 2 seconds. A reset further out than `maxDelayMs` means
 * a longer window; the tool call fails at once with the delay in its message
 * instead of holding the Workers request open.
 */
const REQUEST_RETRY_POLICY: RetryPolicy = {
  maxRetries: 2,
  baseDelayMs: 250,
  maxDelayMs: 2000,
  maxTotalDelayMs: 3000,
};

const isIdempotentOperation = createIdempotentOperationMatcher(() =>
  selectIdempotentWrites(operations),
);

/**
 * Every request goes through the shared transport, which retries each
 * attempt through `sentryRetry`. `SentryApiService` sets its own
 * headers, including Authorization, and as before there is no timeout.
 * `fresh` passes on a tool call's `fresh: true`, for when the transport gets
 * a cache.
 */
const transport = createApiTransport({
  retry: sentryRetry({ policy: REQUEST_RETRY_POLICY }),
  fresh: isFreshRead,
  isIdempotent: isIdempotentOperation,
});

/**
 * {@link transport} that reads the body of a GET within the attempt, so a
 * connection that drops mid-body is retried like one that drops before the
 * headers. Writes keep streaming, as in the CLI.
 */
const bufferedTransport: ApiRequestTransport = {
  request: async (url, init) =>
    await transport.request(url, init, {
      responseBody:
        (init.method ?? "GET").toUpperCase() === "GET" ? "buffer" : "stream",
    }),
};

/**
 * Default cap for returning attachment bytes inline over the MCP transport.
 * A 30 MB attachment takes ~80 MB in memory once base64-encoded and serialized,
 * which fits the Cloudflare Worker's 128 MB isolate with room for the rest of the
 * request; above it, getEventAttachment returns a reference instead of the bytes.
 */
export const DEFAULT_MAX_INLINE_ATTACHMENT_BYTES = 30 * 1024 * 1024;

export type TraceItemType = "spans" | "logs" | "tracemetrics";

export type TraceItemAttributeType = "string" | "number" | "boolean" | "array";
export type TraceItemAttributeSourceType = "sentry" | "user";

export type TraceItemAttributeSource = z.infer<
  typeof TraceItemAttributeSourceSchema
>;

export type TraceItemAttributeContext = z.infer<
  typeof TraceItemAttributeContextSchema
>;

export type TraceItemAttribute = {
  key: string;
  name: string;
  type: TraceItemAttributeType;
  attributeSource: TraceItemAttributeSource;
  secondaryAliases?: string[];
  context?: TraceItemAttributeContext;
};

type TraceItemAttributeChangelogEntry = {
  description?: string;
  version: string;
  prs?: number[];
};

type TraceItemAttributeDatasetStats = {
  cardinality: number | null;
  lastSeen: string | null;
  modifiedCount?: number | null;
};

export type TraceItemAttributeDetails = {
  attributeSource: TraceItemAttributeSource;
  attributeType: TraceItemAttributeType;
  changelog?: TraceItemAttributeChangelogEntry[];
  context?: TraceItemAttributeContext;
  datasets: TraceItemType[];
  lastSeen?: string | null | undefined;
  name: string;
  stats: Partial<Record<TraceItemType, TraceItemAttributeDatasetStats>>;
};

export type TraceItemAttributeSavedContext = z.infer<
  typeof TraceItemAttributeSavedContextSchema
>;

export type TraceItemAttributeDeleteContextResponse = z.infer<
  typeof TraceItemAttributeDeleteContextSchema
>;

export type TraceItemAttributeValidationResult = {
  valid: boolean;
  type?: TraceItemAttributeType;
  error?: string;
};

export type EventsValidationIssue = {
  valid: boolean;
  error?: string;
};

export type EventsNamedValidationIssue = {
  name: string;
  valid: boolean;
  error?: string;
};

export type EventsAttributeValidationResult = {
  name: string;
  valid: boolean;
  type?: TraceItemAttributeType;
  error?: string;
};

export type EventsQueryValidation = {
  valid: boolean;
  error?: string;
  fields: EventsAttributeValidationResult[];
};

export type EventsValidationResult = {
  valid: boolean;
  projects: EventsValidationIssue[];
  dataset: EventsNamedValidationIssue[];
  environment: EventsValidationIssue[];
  field: EventsAttributeValidationResult[];
  query: EventsQueryValidation;
  orderby: EventsAttributeValidationResult[];
};

export const TraceItemAttributeTypeSchema = z.enum([
  "string",
  "number",
  "boolean",
  "array",
]);
export const TraceItemAttributeSourceSchema = z.object({
  source_type: z.enum(["sentry", "user"]),
  is_transformed_alias: z.boolean().optional(),
});

const ValidationErrorSchema = z.string().nullable();

const EventsValidationIssueSchema = z
  .object({
    valid: z.boolean(),
    error: ValidationErrorSchema,
  })
  .transform(({ valid, error }): EventsValidationIssue => ({
    valid,
    ...(error ? { error } : {}),
  }));

const EventsNamedValidationIssueSchema = z
  .object({
    name: z.string(),
    valid: z.boolean(),
    error: ValidationErrorSchema,
  })
  .transform(({ name, valid, error }): EventsNamedValidationIssue => ({
    name,
    valid,
    ...(error ? { error } : {}),
  }));

const EventsAttributeValidationSchema = z
  .object({
    name: z.string(),
    valid: z.boolean(),
    attrType: TraceItemAttributeTypeSchema.nullable(),
    error: ValidationErrorSchema,
  })
  .transform(
    ({ name, valid, attrType, error }): EventsAttributeValidationResult => ({
      name,
      valid,
      ...(attrType ? { type: attrType } : {}),
      ...(error ? { error } : {}),
    }),
  );

const EventsValidationIssueListSchema = z.array(EventsValidationIssueSchema);
const EventsNamedValidationIssueListSchema = z.array(
  EventsNamedValidationIssueSchema,
);
const EventsAttributeValidationListSchema = z.array(
  EventsAttributeValidationSchema,
);
const EventsQueryValidationSchema = z
  .object({
    valid: z.boolean(),
    error: ValidationErrorSchema,
    fields: EventsAttributeValidationListSchema,
  })
  .transform(({ valid, error, fields }): EventsQueryValidation => ({
    valid,
    fields,
    ...(error ? { error } : {}),
  }));

const EventsValidationResponseSchema = z
  .object({
    valid: z.boolean(),
    projects: EventsValidationIssueListSchema,
    dataset: EventsNamedValidationIssueListSchema,
    environment: EventsValidationIssueListSchema,
    field: EventsAttributeValidationListSchema,
    query: EventsQueryValidationSchema,
    orderby: EventsAttributeValidationListSchema,
  })
  .transform((result): EventsValidationResult => result);

const TraceItemAttributeContextSchema = z.object({
  isConvention: z.boolean().optional(),
  isCustom: z.boolean().optional(),
  brief: z.string().optional(),
  isDeprecated: z.boolean().optional(),
  examples: z.array(z.union([z.string(), z.boolean(), z.number()])).optional(),
  replacementAttribute: z.string().optional(),
  details: z.array(z.string()).optional(),
  isInOtel: z.boolean().optional(),
  unit: z.string().optional(),
});

const TraceItemAttributeSchema = z
  .object({
    key: z.string(),
    name: z.string(),
    attributeType: TraceItemAttributeTypeSchema,
    attributeSource: TraceItemAttributeSourceSchema,
    secondaryAliases: z.array(z.string()).optional(),
    context: TraceItemAttributeContextSchema.optional(),
  })
  .transform(
    ({
      key,
      name,
      attributeType,
      attributeSource,
      secondaryAliases,
      context,
    }) => ({
      key,
      name,
      type: attributeType,
      attributeSource,
      ...(secondaryAliases && { secondaryAliases }),
      ...(context && { context }),
    }),
  );

const TraceItemAttributeListSchema = z.array(TraceItemAttributeSchema);

const TraceItemTypeSchema = z.enum(["spans", "logs", "tracemetrics"]);

const TraceItemAttributeDatasetStatsSchema = z
  .object({
    cardinality: z.number().nullable(),
    lastSeen: z.string().nullable(),
    modifiedCount: z.number().nullable().optional(),
  })
  .transform(({ modifiedCount, ...stats }): TraceItemAttributeDatasetStats => ({
    ...stats,
    ...(modifiedCount !== undefined && { modifiedCount }),
  }));

const TraceItemAttributeChangelogEntrySchema = z
  .object({
    version: z.string(),
    prs: z.array(z.number()).optional(),
    description: z.string().optional(),
  })
  .transform(
    ({ version, prs, description }): TraceItemAttributeChangelogEntry => ({
      version,
      ...(prs && { prs }),
      ...(description !== undefined && { description }),
    }),
  );

const TraceItemAttributeDetailsSchema = z
  .object({
    name: z.string(),
    attributeType: TraceItemAttributeTypeSchema,
    attributeSource: TraceItemAttributeSourceSchema,
    datasets: z.array(TraceItemTypeSchema),
    context: TraceItemAttributeContextSchema.optional(),
    stats: z.partialRecord(
      TraceItemTypeSchema,
      TraceItemAttributeDatasetStatsSchema,
    ),
    lastSeen: z.string().nullable().optional(),
    changelog: z.array(TraceItemAttributeChangelogEntrySchema).optional(),
  })
  .transform(
    ({ context, changelog, ...details }): TraceItemAttributeDetails => ({
      ...details,
      ...(context && { context }),
      ...(changelog && { changelog }),
    }),
  );

/** Context a user saved for a custom attribute; `project` is null org-wide. */
const TraceItemAttributeSavedContextSchema = z.object({
  id: z.string(),
  attributeKey: z.string(),
  dataset: z.string().nullable(),
  attributeType: z.string().nullable(),
  project: z.string().nullable(),
  brief: z.string().nullable(),
  additionalContext: z.string().nullable(),
  examples: z.array(z.string()),
  dateCreated: z.string(),
  dateUpdated: z.string(),
});

const TraceItemAttributeSavedContextListSchema = z.object({
  contexts: z.array(TraceItemAttributeSavedContextSchema),
});

const TraceItemAttributeDeleteContextSchema = z.object({
  missingDatasets: z.array(TraceItemTypeSchema).optional(),
});

/**
 * Sentry API client service for interacting with Sentry's REST API.
 *
 * This service provides a comprehensive interface to Sentry's API endpoints,
 * handling authentication, error processing, multi-region support, and
 * response validation through Zod schemas.
 *
 * Key Features:
 * - Multi-region support for Sentry SaaS and self-hosted instances
 * - Automatic schema validation with Zod
 * - Enhanced error handling with LLM-friendly messages
 * - URL generation for Sentry resources (issues, traces)
 * - Bearer token authentication
 * - Uses HTTPS by default, with opt-in HTTP for self-hosted stdio deployments
 *
 * @example Basic Usage
 * ```typescript
 * const apiService = new SentryApiService({
 *   accessToken: "your-token",
 *   host: "sentry.io"
 * });
 *
 * const orgs = await apiService.listOrganizations();
 * const issues = await apiService.listIssues({
 *   organizationSlug: "my-org",
 *   query: "is:unresolved"
 * });
 * ```
 *
 * @example Multi-Region Support
 * ```typescript
 * // Self-hosted instance with hostname
 * const selfHosted = new SentryApiService({
 *   accessToken: "token",
 *   host: "sentry.company.com"
 * });
 *
 * // Regional endpoint override
 * const issues = await apiService.listIssues(
 *   { organizationSlug: "org" },
 *   { host: "eu.sentry.io" }
 * );
 * ```
 */
export class SentryApiService {
  private accessToken: string | null;
  private clientId: string | null;
  private clientName: string | null;
  private clientFamily: string | null;
  private utmSource: string | null;
  protected host: string;
  protected protocol: SentryProtocol;
  protected apiPrefix: string;
  /** Cancels every request this service sends, such as a tool call's signal. */
  readonly signal?: AbortSignal | undefined;
  private readonly core = this.createCore(bufferedTransport);
  /** For files, which can be too large to hold twice in memory. */
  private readonly streamingCore = this.createCore(transport);

  /**
   * Creates a new Sentry API service instance.
   *
   * Uses HTTPS by default. Stdio may opt into HTTP for self-hosted deployments.
   *
   * @param config Configuration object
   * @param config.accessToken OAuth access token for authentication (optional for some endpoints)
   * @param config.host Sentry hostname (e.g. "sentry.io", "sentry.example.com")
   * @param config.clientId DCR-registered OAuth client ID
   * @param config.clientName DCR-registered OAuth client name
   * @param config.clientFamily Bucketed client family (e.g. "claude-code", "cursor")
   * @param config.utmSource Sanitized MCP request attribution source
   * @param config.signal Aborts every request, retry wait, and pagination walk of this service
   */
  constructor({
    accessToken = null,
    host = "sentry.io",
    protocol = "https",
    clientId = null,
    clientName = null,
    clientFamily = null,
    utmSource = null,
    signal,
  }: {
    accessToken?: string | null;
    host?: string | undefined;
    protocol?: SentryProtocol | undefined;
    clientId?: string | null | undefined;
    clientName?: string | null | undefined;
    clientFamily?: string | null | undefined;
    utmSource?: string | null | undefined;
    signal?: AbortSignal | undefined;
  }) {
    this.accessToken = accessToken;
    this.clientId = clientId;
    this.clientName = clientName;
    this.clientFamily = clientFamily;
    this.utmSource = utmSource;
    this.host = host;
    this.protocol = protocol;
    this.apiPrefix = `${protocol}://${host}${API_BASE_PATH}`;
    this.signal = signal;
  }

  private createCore(requestTransport: ApiRequestTransport): ApiClientCore {
    return this.withSignal(
      createApiClientCore({
        transport: requestTransport,
        headers: () => this.requestHeaders(),
        logger: {
          warn: (message, extra) =>
            logWarn(message, { loggerScope: ["api", "client"], extra }),
        },
      }),
    );
  }

  /**
   * `core` with {@link signal} on every request, including SDK operations
   * and shared endpoint wrappers. The signal reaches the core itself, so an
   * aborted request rejects with the signal's reason instead of a network
   * error, and the transport stops its retry waits.
   */
  private withSignal(core: ApiClientCore): ApiClientCore {
    const requestInit = (init: RequestInit = {}): RequestInit => {
      if (!this.signal) {
        return init;
      }
      return {
        ...init,
        signal: init.signal
          ? AbortSignal.any([this.signal, init.signal])
          : this.signal,
      };
    };
    return {
      request: (origin, path, init, options) =>
        core.request(origin, path, requestInit(init), options),
      requestJson: (origin, path, init) =>
        core.requestJson(origin, path, requestInit(init)),
      sdkClient: (origin, expectedPath) => {
        const client = core.sdkClient(origin, expectedPath);
        if (this.signal) {
          client.setConfig({ signal: this.signal });
        }
        return client;
      },
    };
  }

  /**
   * Updates the host for API requests.
   *
   * Used for multi-region support or switching between Sentry instances.
   * Preserves the configured URL scheme.
   *
   * @param host New hostname to use for API requests
   */
  setHost(host: string) {
    this.host = host;
    this.apiPrefix = `${this.protocol}://${this.host}${API_BASE_PATH}`;
  }

  /**
   * Whether API control requests and web URLs use public SaaS routing.
   */
  private isPublicSaas(): boolean {
    return isPublicSentryHost(this.host);
  }

  /** Headers for every request after `Content-Type`. */
  private requestHeaders(): Record<string, string> {
    const headers: Record<string, string> = { "User-Agent": getUserAgent() };
    if (this.accessToken !== null) {
      const authorization = sentryBearerHeader(this.accessToken);
      if (authorization === null) {
        throw new ConfigurationError("Malformed authentication token");
      }
      headers["Authorization"] = authorization;
    }
    if (this.clientId) {
      headers["X-Sentry-MCP-Client-Id"] = this.clientId;
    }
    if (this.clientName) {
      headers["X-Sentry-MCP-Client-Name"] = this.clientName;
    }
    if (this.clientFamily) {
      headers["X-Sentry-MCP-Client-Family"] = this.clientFamily;
    }
    if (this.utmSource) {
      headers["X-Sentry-MCP-Utm-Source"] = this.utmSource;
    }
    return headers;
  }

  private origin(host: string = this.host): string {
    return `${this.protocol}://${host}`;
  }

  /**
   * Makes an authenticated request through the shared client core
   * (`@sentry/api/client`), which maps network failures
   * and error responses to `ApiError` subclasses.
   *
   * Retries happen in the transport, never here, so they do not stack: a
   * rate-limited (429) request, or a GET that hits a 500/502/503/504 or a
   * network failure, is retried under `REQUEST_RETRY_POLICY`, and the final
   * failure is thrown here, with
   * `ApiRateLimitError.retryAfterMs` from its headers.
   * Callers that opt a status into `allowStatuses` receive the raw response.
   * A caller that reads a file passes `stream`, which returns the response
   * before its body is read; a connection that drops after that is not retried.
   *
   * @param path API endpoint path (without /api/0 prefix)
   * @param options Fetch options
   * @param requestOptions Additional request configuration
   * @returns Promise resolving to Response object
   * @throws {ApiError} Enhanced API errors with user-friendly messages
   * @throws {Error} Network or parsing errors
   */
  private async request(
    path: string,
    options: RequestInit = {},
    {
      host,
      allowStatuses,
      stream = false,
    }: {
      host?: string | undefined;
      allowStatuses?: number[];
      stream?: boolean;
    } = {},
  ): Promise<Response> {
    const core = stream ? this.streamingCore : this.core;
    return await core.request(
      this.origin(host),
      path,
      options,
      omitUndefined({ allowStatuses }),
    );
  }

  /**
   * Makes a request to the Sentry API and parses the JSON response,
   * checking its Content-Type.
   *
   * @param path API endpoint path (without /api/0 prefix)
   * @param options Fetch options
   * @param requestOptions Additional request configuration
   * @returns Promise resolving to the parsed JSON response
   * @throws {ApiError} Enhanced API errors with user-friendly messages
   * @throws {Error} Network, parsing, or validation errors
   */
  private async requestJSON(
    path: string,
    options: RequestInit = {},
    requestOptions?: { host?: string | undefined },
  ): Promise<unknown> {
    return await this.core.requestJson(
      this.origin(requestOptions?.host),
      path,
      options,
    );
  }

  /** Let SDK operations build paths and queries while the core owns transport and errors. */
  private sdkClient(expectedPath: string, host: string = this.host) {
    return this.core.sdkClient(this.origin(host), expectedPath);
  }

  /** Sentry App routes live on the control silo, which is sentry.io on SaaS. */
  private controlHost(opts?: RequestOptions): string | undefined {
    return this.isPublicSaas() ? "sentry.io" : opts?.host;
  }

  /**
   * A per-call signal for an SDK operation. Passing `signal` replaces the
   * service signal `sdkClient` sets, so this combines the two.
   */
  private sdkSignal(signal: AbortSignal | undefined): { signal?: AbortSignal } {
    if (!signal) return {};
    return {
      signal: this.signal ? AbortSignal.any([this.signal, signal]) : signal,
    };
  }

  /** The core and origin a shared endpoint wrapper sends to. */
  private target(host?: string): ApiTarget {
    return { core: this.core, origin: this.origin(host) };
  }

  /**
   * Generates a Sentry issue URL for browser navigation.
   *
   * Handles both SaaS (subdomain-based) and self-hosted URL formats.
   * Uses the configured protocol.
   *
   * @param organizationSlug Organization identifier
   * @param issueId Issue identifier (short ID or numeric ID)
   * @returns Full URL to the issue in Sentry UI
   *
   * @example
   * ```typescript
   * // SaaS: https://my-org.sentry.io/issues/PROJ-123
   * apiService.getIssueUrl("my-org", "PROJ-123")
   *
   * // Self-hosted: https://sentry.company.com/organizations/my-org/issues/PROJ-123
   * apiService.getIssueUrl("my-org", "PROJ-123")
   * ```
   */
  getIssueUrl(organizationSlug: string, issueId: string): string {
    return getIssueUrlUtil(this.host, organizationSlug, issueId, this.protocol);
  }

  /**
   * Generates a Sentry trace URL for performance investigation.
   *
   * Uses the configured protocol.
   *
   * @param organizationSlug Organization identifier
   * @param traceId Trace identifier (hex string)
   * @returns Full URL to the trace in Sentry UI
   *
   * @example
   * ```typescript
   * const traceUrl = apiService.getTraceUrl("my-org", "6a477f5b0f31ef7b6b9b5e1dea66c91d");
   * // https://my-org.sentry.io/explore/traces/trace/6a477f5b0f31ef7b6b9b5e1dea66c91d
   * ```
   */
  getTraceUrl(organizationSlug: string, traceId: string): string {
    return getTraceUrlUtil(this.host, organizationSlug, traceId, this.protocol);
  }

  getSeerAutoReloadUrl(organizationSlug: string): string {
    return getSeerAutoReloadUrlUtil(this.host, organizationSlug, this.protocol);
  }

  getInvestigationUrl(
    organizationSlug: string,
    investigationId: string,
  ): string {
    return getInvestigationUrlUtil(
      this.host,
      organizationSlug,
      investigationId,
      this.protocol,
    );
  }

  getLogUrl(organizationSlug: string, logId: string): string {
    return getLogUrlUtil(this.host, organizationSlug, logId, this.protocol);
  }

  getReplayUrl(organizationSlug: string, replayId: string): string {
    return getReplayUrlUtil(
      this.host,
      organizationSlug,
      replayId,
      this.protocol,
    );
  }

  getAIConversationUrl(
    organizationSlug: string,
    conversationId: string,
  ): string {
    return getAIConversationUrlUtil(
      this.host,
      organizationSlug,
      conversationId,
      this.protocol,
    );
  }

  /** Builds the Sentry UI URL for the AI Conversations list with optional filters. */
  getAIConversationsUrl(
    organizationSlug: string,
    options?: {
      query?: string | undefined;
      project?: string[] | undefined;
      environment?: string | string[] | undefined;
      statsPeriod?: string | undefined;
      start?: string | undefined;
      end?: string | undefined;
      sort?: string | undefined;
    },
  ): string {
    return getAIConversationsUrlUtil(
      this.host,
      organizationSlug,
      options,
      this.protocol,
    );
  }

  getProfileUrl(
    organizationSlug: string,
    projectSlug: string,
    profileId: string,
  ): string {
    return getProfileUrlUtil(
      this.host,
      organizationSlug,
      projectSlug,
      profileId,
      this.protocol,
    );
  }

  getContinuousProfileUrl(
    organizationSlug: string,
    projectSlug: string,
    options: {
      profilerId: string;
      start: string;
      end: string;
    },
  ): string {
    return getContinuousProfileUrlUtil(
      this.host,
      organizationSlug,
      projectSlug,
      options,
      this.protocol,
    );
  }

  getReplaysSearchUrl(
    organizationSlug: string,
    options: Parameters<typeof getReplaysSearchUrlUtil>[2] = {},
  ): string {
    return getReplaysSearchUrlUtil(
      this.host,
      organizationSlug,
      options,
      this.protocol,
    );
  }

  getMonitorUrl(
    organizationSlug: string,
    monitorSlug: string,
    projectSlug?: string,
  ): string {
    return getMonitorUrlUtil(
      this.host,
      organizationSlug,
      monitorSlug,
      this.protocol,
      projectSlug,
    );
  }

  getUptimeMonitorUrl(
    organizationSlug: string,
    uptimeMonitorId: string | number,
  ): string {
    return this.getDetectorUrl(organizationSlug, uptimeMonitorId);
  }

  getDetectorUrl(
    organizationSlug: string,
    detectorId: string | number,
  ): string {
    return getUptimeMonitorUrlUtil(
      this.host,
      organizationSlug,
      detectorId,
      this.protocol,
    );
  }

  getReleaseUrl(organizationSlug: string, releaseVersion: string): string {
    return getReleaseUrlUtil(
      this.host,
      organizationSlug,
      releaseVersion,
      this.protocol,
    );
  }

  getDashboardUrl(
    organizationSlug: string,
    dashboardId: string,
    options: DashboardUrlOptions = {},
  ): string {
    return getDashboardUrlUtil(
      this.host,
      organizationSlug,
      dashboardId,
      options,
      this.protocol,
    );
  }

  getIssueAlertRuleUrl(
    organizationSlug: string,
    ruleId: string | number,
  ): string {
    const encodedRuleId = encodeURIComponent(String(ruleId));
    if (this.isPublicSaas()) {
      return `${this.protocol}://${organizationSlug}.sentry.io/monitors/alerts/${encodedRuleId}/`;
    }
    return `${this.protocol}://${this.host}/organizations/${organizationSlug}/monitors/alerts/${encodedRuleId}/`;
  }

  getMetricAlertRuleUrl(
    organizationSlug: string,
    ruleId: string | number,
  ): string {
    const encodedRuleId = encodeURIComponent(String(ruleId));
    if (this.isPublicSaas()) {
      return `${this.protocol}://${organizationSlug}.sentry.io/issues/alerts/rules/details/${encodedRuleId}/`;
    }
    return `${this.protocol}://${this.host}/organizations/${organizationSlug}/issues/alerts/rules/details/${encodedRuleId}/`;
  }

  // ================================================================================
  // URL BUILDERS FOR DIFFERENT SENTRY APIS
  // ================================================================================

  /**
   * Builds a URL for the legacy Discover API (used by errors dataset).
   *
   * The Discover API is the older query interface that includes aggregate
   * functions directly in the field list.
   *
   * @example
   * // URL format: /explore/discover/homepage/?field=title&field=count_unique(user)
   * buildDiscoverUrl("my-org", "level:error", "123", ["title", "count_unique(user)"], "-timestamp")
   */
  private buildDiscoverUrl(params: {
    organizationSlug: string;
    query: string;
    projectId?: string | undefined;
    fields?: string[] | undefined;
    sort?: string | undefined;
    statsPeriod?: string | undefined;
    start?: string | undefined;
    end?: string | undefined;
    aggregateFunctions?: string[] | undefined;
    groupByFields?: string[] | undefined;
  }): string {
    const {
      organizationSlug,
      query,
      projectId,
      fields,
      sort,
      statsPeriod,
      start,
      end,
      aggregateFunctions,
    } = params;

    const urlParams = new URLSearchParams();

    // Discover API specific parameters
    urlParams.set("dataset", "errors");
    urlParams.set("queryDataset", "error-events");
    urlParams.set("query", query);

    if (projectId) {
      urlParams.set("project", projectId);
    }

    // Discover API includes aggregate functions directly in field list
    if (fields && fields.length > 0) {
      for (const field of fields) {
        urlParams.append("field", field);
      }
    } else {
      // Default fields for Discover
      urlParams.append("field", "title");
      urlParams.append("field", "project");
      urlParams.append("field", "user.display");
      urlParams.append("field", "timestamp");
    }

    urlParams.set("sort", sort || "-timestamp");

    // Add time parameters - either statsPeriod or start/end
    if (start && end) {
      urlParams.set("start", start);
      urlParams.set("end", end);
    } else {
      urlParams.set("statsPeriod", statsPeriod || "24h");
    }

    // Check if this is an aggregate query
    const isAggregate = (aggregateFunctions?.length ?? 0) > 0;
    if (isAggregate) {
      urlParams.set("mode", "aggregate");
      // For aggregate queries in Discover, set yAxis to the first aggregate function
      const [firstAggregate] = aggregateFunctions ?? [];
      if (firstAggregate !== undefined) {
        urlParams.set("yAxis", firstAggregate);
      }
    } else {
      urlParams.set("yAxis", "count()");
    }

    // Public SaaS uses sentry.io for web UI URLs regardless of region.
    // Regional subdomains (e.g., us.sentry.io) are only for API endpoints
    const webHost = this.isPublicSaas() ? "sentry.io" : this.host;
    const path = this.isPublicSaas()
      ? `${this.protocol}://${organizationSlug}.${webHost}/explore/discover/homepage/`
      : `${this.protocol}://${this.host}/organizations/${organizationSlug}/explore/discover/homepage/`;

    return `${path}?${urlParams.toString()}`;
  }

  private isAggregateExplorerQuery(params: ExplorerAggregateParams): boolean {
    return Boolean(
      params.timeSeries ||
      params.aggregateFunctions?.length ||
      params.fields?.some(isAggregateFieldOrEquation),
    );
  }

  /**
   * Adds the structured aggregate fields shared by the Spans and Logs Explorer
   * URL formats. Each group-by and collection of y-axes is encoded as a
   * separate JSON-valued `aggregateField` parameter.
   *
   * @example
   * aggregateField={"groupBy":"span.op"}&aggregateField={"yAxes":["count()"]}
   */
  private appendAggregateFields(
    urlParams: URLSearchParams,
    params: ExplorerAggregateParams,
  ): void {
    const { fields, aggregateFunctions, groupByFields, timeSeries } = params;

    if (timeSeries) {
      for (const axis of timeSeries.axes) {
        urlParams.append(
          "aggregateField",
          JSON.stringify(toExploreVisualize(axis)),
        );
      }
      return;
    }

    if (aggregateFunctions?.length || groupByFields?.length) {
      // Prefer the structured aggregate metadata returned by search_events.
      for (const field of groupByFields ?? []) {
        urlParams.append("aggregateField", JSON.stringify({ groupBy: field }));
      }

      if (aggregateFunctions?.length) {
        urlParams.append(
          "aggregateField",
          JSON.stringify({ yAxes: aggregateFunctions }),
        );
      }
      return;
    }

    // Fall back to deriving aggregate metadata from the selected fields.
    const {
      columns: parsedGroupByFields,
      aggregates: parsedAggregateFunctions,
    } = getColumnsAndAggregates(fields ?? []);

    for (const field of parsedGroupByFields) {
      urlParams.append("aggregateField", JSON.stringify({ groupBy: field }));
    }

    if (parsedAggregateFunctions.length > 0) {
      urlParams.append(
        "aggregateField",
        JSON.stringify({ yAxes: parsedAggregateFunctions }),
      );
    }
  }

  private appendExplorerTimeParams(
    urlParams: URLSearchParams,
    params: {
      statsPeriod?: string | undefined;
      start?: string | undefined;
      end?: string | undefined;
      timeSeries?: TimeSeriesQuery | undefined;
    },
  ): void {
    if (params.start && params.end) {
      urlParams.set("start", params.start);
      urlParams.set("end", params.end);
    } else {
      urlParams.set("statsPeriod", params.statsPeriod || "24h");
    }
    if (params.timeSeries?.interval) {
      urlParams.set("interval", params.timeSeries.interval);
    }
  }

  private buildExplorePath(
    organizationSlug: string,
    page: "logs" | "traces",
  ): string {
    // Public SaaS uses sentry.io for web UI URLs regardless of region.
    // Regional subdomains (e.g., us.sentry.io) are only for API endpoints.
    if (this.isPublicSaas()) {
      return `${this.protocol}://${organizationSlug}.sentry.io/explore/${page}/`;
    }
    return `${this.protocol}://${this.host}/organizations/${organizationSlug}/explore/${page}/`;
  }

  /** Builds a Spans Explorer URL using its `query`, `field`, and `sort` contract. */
  private buildSpansExplorerUrl(params: ExplorerUrlParams): string {
    const { organizationSlug, query, projectId, fields, sort } = params;

    const urlParams = new URLSearchParams();
    urlParams.set("query", query);

    if (projectId) {
      urlParams.set("project", projectId);
    }

    const isAggregateQuery = this.isAggregateExplorerQuery(params);

    if (isAggregateQuery) {
      this.appendAggregateFields(urlParams, params);
      urlParams.set("mode", "aggregate");
    } else {
      for (const field of fields ?? []) {
        urlParams.append("field", field);
      }
    }

    // Explore reads the aggregate table's sort from `aggregateSort`.
    if (sort) {
      urlParams.set(isAggregateQuery ? "aggregateSort" : "sort", sort);
    }

    this.appendExplorerTimeParams(urlParams, params);
    urlParams.set("table", "span");

    return `${this.buildExplorePath(organizationSlug, "traces")}?${urlParams.toString()}`;
  }

  /**
   * Builds a Logs Explorer URL using its logs-specific page parameters.
   * Sample and aggregate views use distinct field and sort parameters, and an
   * omitted project is represented by `project=-1` to preserve all-project scope.
   */
  private buildLogsExplorerUrl(params: ExplorerUrlParams): string {
    const { organizationSlug, query, projectId, fields, sort } = params;
    const urlParams = new URLSearchParams();

    urlParams.set("logsQuery", query);
    urlParams.set("project", projectId ?? "-1");

    const isAggregateQuery = this.isAggregateExplorerQuery(params);
    if (isAggregateQuery) {
      this.appendAggregateFields(urlParams, params);
    } else {
      for (const field of fields ?? []) {
        urlParams.append("logsFields", field);
      }
    }

    urlParams.set("mode", isAggregateQuery ? "aggregate" : "samples");
    if (sort) {
      urlParams.set(
        isAggregateQuery ? "logsAggregateSortBys" : "logsSortBys",
        sort,
      );
    }

    this.appendExplorerTimeParams(urlParams, params);
    return `${this.buildExplorePath(organizationSlug, "logs")}?${urlParams.toString()}`;
  }

  private extractTraceMetricsFromResults(
    eventData?: Record<string, unknown>[],
  ): TraceMetricIdentifier[] {
    const metrics = new Map<string, TraceMetricIdentifier>();

    for (const event of eventData ?? []) {
      const name = event["metric.name"];
      const type = event["metric.type"];
      const rawUnit = event["metric.unit"];

      if (typeof name !== "string" || typeof type !== "string") {
        continue;
      }

      const unit =
        typeof rawUnit === "string" && rawUnit !== "-" ? rawUnit : undefined;
      const key = `${name}|${type}|${unit ?? ""}`;

      if (!metrics.has(key)) {
        metrics.set(key, { name, type, unit });
      }
    }

    return [...metrics.values()];
  }

  /**
   * Generates a Sentry events explorer URL for viewing search results.
   *
   * Routes to the appropriate API based on dataset:
   * - Errors: Uses legacy Discover API
   * - Spans/Logs: Uses modern EAP (Event Analytics Platform) API
   * - Metrics: Uses the Metrics page URL format
   *
   * @param organizationSlug Organization identifier
   * @param query Sentry search query
   * @param projectId Optional project filter
   * @param dataset Dataset type (spans, errors, logs, or metrics)
   * @param fields Array of fields to include in results
   * @param sort Sort parameter (e.g., "-timestamp", "-count()")
   * @param aggregateFunctions Array of aggregate functions for aggregate queries
   * @param groupByFields Array of fields to group by for aggregate queries
   * @param statsPeriod Relative time period (e.g., "24h", "7d")
   * @param start Absolute start time (ISO 8601)
   * @param end Absolute end time (ISO 8601)
   * @param eventData Optional event rows used to derive trace metric identity for metrics sample URLs
   * @returns Full URL to the events explorer in Sentry UI
   */
  getEventsExplorerUrl(
    organizationSlug: string,
    query: string,
    projectId?: string,
    dataset: EventsDataset = "spans",
    fields?: string[],
    sort?: string,
    aggregateFunctions?: string[],
    groupByFields?: string[],
    statsPeriod?: string,
    start?: string,
    end?: string,
    eventData?: Record<string, unknown>[],
    timeSeries?: TimeSeriesQuery,
  ): string {
    if (dataset === "errors") {
      // Route to legacy Discover API
      return this.buildDiscoverUrl({
        organizationSlug,
        query,
        projectId,
        fields,
        sort,
        statsPeriod,
        start,
        end,
        aggregateFunctions,
        groupByFields,
      });
    }

    if (isMetricsDataset(dataset)) {
      return getTraceMetricsExploreUrl(
        this.host,
        organizationSlug,
        {
          query,
          projectId,
          sort,
          statsPeriod,
          start,
          end,
          aggregateFunctions,
          groupByFields,
          traceMetrics: this.extractTraceMetricsFromResults(eventData),
          timeSeries,
        },
        this.protocol,
      );
    }

    if (isProfilesDataset(dataset)) {
      return getProfilingExplorerUrl(
        this.host,
        organizationSlug,
        {
          query,
          projectId,
          fields,
          sort,
          statsPeriod,
          start,
          end,
          aggregateFunctions,
          groupByFields,
        },
        this.protocol,
      );
    }

    const explorerParams = {
      organizationSlug,
      query,
      projectId,
      fields,
      sort,
      statsPeriod,
      start,
      end,
      aggregateFunctions,
      groupByFields,
      timeSeries,
    };

    return dataset === "logs"
      ? this.buildLogsExplorerUrl(explorerParams)
      : this.buildSpansExplorerUrl(explorerParams);
  }

  /**
   * Retrieves the authenticated user's profile information.
   *
   * @returns User profile data
   * @throws {ApiError} If authentication fails or user not found
   */
  async getAuthenticatedUser(): Promise<User> {
    // User identity belongs to the deployment's control host. Single-tenant
    // and self-hosted deployments keep their configured host.
    return await getAuthenticatedUser(
      this.target(this.isPublicSaas() ? "sentry.io" : undefined),
      UserSchema,
    );
  }

  /**
   * Scopes Sentry grants the request's credential (`GET /api/0/`), or null
   * when Sentry names none. Unlike `/auth/`, this answers for org auth tokens.
   */
  async getAuthScopes(): Promise<string[] | null> {
    const { data } = await retrieveApiIndex({
      client: this.sdkClient("/", this.controlHost()),
      throwOnError: true,
    });
    return data.auth?.scopes ?? null;
  }

  /**
   * Lists a page of organizations accessible to the authenticated user.
   *
   * Queries the `/organizations/` endpoint on the root host.
   *
   * @param params Query parameters
   * @param params.query Search query to filter organizations by name/slug
   * @param params.limit Maximum number of organizations to return (defaults to 25)
   * @param params.cursor Pagination cursor from a previous call's nextCursor
   * @returns A page of organizations across all accessible regions, plus a cursor for the next page (null once exhausted)
   *
   * @example
   * ```typescript
   * const { organizations } = await apiService.listOrganizations();
   * organizations.forEach(org => {
   *   // regionUrl present for Cloud Service, empty for self-hosted
   *   console.log(`${org.name} (${org.slug}) - ${org.links?.regionUrl || 'No region URL'}`);
   * });
   * ```
   */
  async listOrganizations(params?: {
    query?: string | undefined;
    limit?: number;
    cursor?: string | null | undefined;
  }): Promise<{ organizations: OrganizationList; nextCursor: string | null }> {
    // Public SaaS lists across regions on sentry.io; single-tenant instances
    // keep organization discovery on their configured host.
    const { items, nextCursor } = await listOrganizations(
      this.target(this.isPublicSaas() ? "sentry.io" : this.host),
      omitUndefined(params ?? {}),
      OrganizationListSchema,
    );
    return {
      organizations: items,
      nextCursor,
    };
  }

  /**
   * Gets a single organization by slug.
   *
   * @param organizationSlug Organization identifier
   * @param params Query parameters
   * @param params.includeFeatureFlags Include `features` in the response (omitted by Sentry otherwise)
   * @param params.detailed Include projects and teams (Sentry defaults to true)
   * @param opts Request options including host override
   * @returns Organization data
   */
  async getOrganization(
    organizationSlug: string,
    params?: { includeFeatureFlags?: boolean; detailed?: boolean },
    opts?: RequestOptions,
  ) {
    return await getOrganization(
      this.target(opts?.host),
      { organizationSlug, ...params },
      OrganizationSchema,
    );
  }

  /**
   * Lists a page of teams within an organization.
   *
   * @param organizationSlug Organization identifier
   * @param params Query parameters
   * @param params.query Search query to filter teams by name/slug
   * @param params.limit Maximum number of teams to return
   * @param params.cursor Pagination cursor from a previous call's nextCursor
   * @param opts Request options including host override
   * @returns A page of teams in the organization, plus a cursor for the next page (null once exhausted)
   */
  async listTeams(
    organizationSlug: string,
    params?: {
      query?: string | undefined;
      limit?: number;
      cursor?: string | null | undefined;
    },
    opts?: RequestOptions,
  ): Promise<{ teams: TeamList; nextCursor: string | null }> {
    const { items, nextCursor } = await listTeams(
      this.target(opts?.host),
      omitUndefined({ organizationSlug, ...params }),
      TeamListSchema,
    );
    return {
      teams: items,
      nextCursor,
    };
  }

  /**
   * Creates a new team within an organization.
   *
   * @param params Team creation parameters
   * @param params.organizationSlug Organization identifier
   * @param params.name Team name
   * @param opts Request options
   * @returns Created team data
   * @throws {ApiError} If team creation fails (e.g., name conflicts)
   */
  async createTeam(
    {
      organizationSlug,
      name,
    }: {
      organizationSlug: string;
      name: string;
    },
    opts?: RequestOptions,
  ): Promise<Team> {
    return await createTeam(
      this.target(opts?.host),
      { organizationSlug, name },
      TeamSchema,
    );
  }

  /**
   * Lists projects within an organization.
   *
   * @param organizationSlug Organization identifier
   * @param params Query parameters
   * @param params.query Search query to filter projects by name/slug
   * @param params.limit Maximum number of projects to return
   * @param params.cursor Pagination cursor from a previous call's nextCursor
   * @param opts Request options
   * @returns Projects in the organization, plus a cursor for the next page (null once exhausted)
   */
  async listProjects(
    organizationSlug: string,
    params?: {
      query?: string | undefined;
      limit?: number;
      cursor?: string | null | undefined;
    },
    opts?: RequestOptions,
  ): Promise<{ projects: ProjectList; nextCursor: string | null }> {
    const { items, nextCursor } = await listProjects(
      this.target(opts?.host),
      omitUndefined({ organizationSlug, ...params }),
      ProjectListSchema,
    );
    return {
      projects: items,
      nextCursor,
    };
  }

  async listDashboards(
    {
      organizationSlug,
      query,
      sortBy,
      limit = 10,
      cursor,
    }: {
      organizationSlug: string;
      query?: string | null | undefined;
      sortBy?: "title" | "-title" | "dateCreated" | "-dateCreated";
      limit?: number;
      cursor?: string | null | undefined;
    },
    opts?: RequestOptions,
  ): Promise<{ dashboards: DashboardListItem[]; nextCursor: string | null }> {
    const { items, nextCursor } = await listDashboards(
      this.target(opts?.host),
      omitUndefined({ organizationSlug, query, sortBy, limit, cursor }),
      DashboardListSchema,
    );
    return { dashboards: items, nextCursor };
  }

  async getDashboard(
    {
      organizationSlug,
      dashboardId,
    }: {
      organizationSlug: string;
      dashboardId: string;
    },
    opts?: RequestOptions,
  ): Promise<Dashboard> {
    return await getDashboard(
      this.target(opts?.host),
      { organizationSlug, dashboardId },
      DashboardSchema,
    );
  }

  async getExploreSavedQuery(organizationSlug: string, id: string) {
    const body = await this.requestJSON(
      apiPath`/organizations/${organizationSlug}/explore/saved/${id}/`,
    );
    return exploreSavedQueryResponse.parse(body);
  }

  getExploreSavedQueriesUrl(organizationSlug: string, name: string) {
    return getExploreSavedQueriesUrl(
      this.host,
      organizationSlug,
      name,
      this.protocol,
    );
  }

  async saveExploreQuery(
    organizationSlug: string,
    definition: ExploreSavedQueryWrite,
    id?: string,
  ) {
    const path = id
      ? apiPath`/organizations/${organizationSlug}/explore/saved/${id}/`
      : apiPath`/organizations/${organizationSlug}/explore/saved/`;
    const body = await this.requestJSON(path, {
      method: id ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(definition),
    });
    return exploreSavedQueryResponse.parse(body);
  }

  async createDashboard(
    params: { organizationSlug: string; body: DashboardWrite },
    opts?: RequestOptions,
  ): Promise<Dashboard> {
    return await createDashboard(this.target(opts?.host), params);
  }

  /** Replaces the widget list: existing widgets left out of `body.widgets` are deleted. */
  async updateDashboard(
    params: {
      organizationSlug: string;
      dashboardId: string;
      body: DashboardWrite;
    },
    opts?: RequestOptions,
  ): Promise<Dashboard> {
    return await updateDashboard(this.target(opts?.host), params);
  }

  async deleteDashboard(
    params: { organizationSlug: string; dashboardId: string },
    opts?: RequestOptions,
  ): Promise<void> {
    await deleteDashboard(this.target(opts?.host), params);
  }

  /**
   * Gets a single project by slug or ID.
   *
   * Always sends `collapse=organization`, so `organization` is only
   * `{id, slug}`. Without it Sentry checks every organization feature flag,
   * which is most of the request time.
   *
   * @param params Project fetch parameters
   * @param params.organizationSlug Organization identifier
   * @param params.projectSlugOrId Project slug or numeric ID
   * @param opts Request options
   * @returns Project data
   */
  async getProject(
    {
      organizationSlug,
      projectSlugOrId,
    }: {
      organizationSlug: string;
      projectSlugOrId: string;
    },
    opts?: RequestOptions,
  ): Promise<Project> {
    return await getProject(
      this.target(opts?.host),
      { organizationSlug, projectSlugOrId, collapse: "organization" },
      ProjectSchema,
    );
  }

  /**
   * Creates a new project within a team.
   *
   * @param params Project creation parameters
   * @param params.organizationSlug Organization identifier
   * @param params.teamSlug Team identifier
   * @param params.name Project name
   * @param params.slug Optional project slug
   * @param params.platform Platform identifier (e.g., "javascript", "python")
   * @param opts Request options
   * @returns Created project data
   */
  async createProject(
    {
      organizationSlug,
      teamSlug,
      name,
      slug,
      platform,
    }: {
      organizationSlug: string;
      teamSlug: string;
      name: string;
      slug?: string | null;
      platform?: string | null;
    },
    opts?: RequestOptions,
  ): Promise<Project> {
    return await createProject(
      this.target(opts?.host),
      omitUndefined({ organizationSlug, teamSlug, name, slug, platform }),
      ProjectSchema,
    );
  }

  /**
   * Updates an existing project's configuration.
   *
   * @param params Project update parameters
   * @param params.organizationSlug Organization identifier
   * @param params.projectSlug Current project identifier
   * @param params.name New project name (optional)
   * @param params.slug New project slug (optional)
   * @param params.platform New platform identifier (optional)
   * @param opts Request options
   * @returns Updated project data
   */
  async updateAgenticOnboardingStatus(
    {
      organizationSlug,
      update,
    }: {
      organizationSlug: string;
      update: AgenticOnboardingStatusUpdate;
    },
    opts?: RequestOptions,
  ): Promise<AgenticOnboardingRun> {
    return await updateAgenticOnboardingStatus(
      this.target(opts?.host),
      { organizationSlug, update },
      AgenticOnboardingRunSchema,
    );
  }

  async updateProject(
    {
      organizationSlug,
      projectSlug,
      name,
      slug,
      platform,
    }: {
      organizationSlug: string;
      projectSlug: string;
      name?: string | null;
      slug?: string | null;
      platform?: string | null;
    },
    opts?: RequestOptions,
  ): Promise<Project> {
    return await updateProject(
      this.target(opts?.host),
      omitUndefined({ organizationSlug, projectSlug, name, slug, platform }),
      ProjectSchema,
    );
  }

  async listRepos(
    {
      organizationSlug,
      query,
    }: {
      organizationSlug: string;
      query?: string;
    },
    opts?: RequestOptions,
  ) {
    return await listRepositories(
      this.target(opts?.host),
      omitUndefined({ organizationSlug, query }),
      RepositoryListSchema,
    );
  }

  async linkProjectRepository(
    {
      organizationSlug,
      projectSlug,
      repository,
      provider,
    }: {
      organizationSlug: string;
      projectSlug: string;
      repository: string;
      provider?: string | null;
    },
    opts?: RequestOptions,
  ) {
    return await linkProjectRepository(
      this.target(opts?.host),
      omitUndefined({ organizationSlug, projectSlug, repository, provider }),
      ProjectRepositoryMappingSchema,
    );
  }

  async listIssueAlertRules(
    params: {
      organizationSlug: string;
      projectSlug?: string;
      query?: string;
      cursor?: string;
      limit?: number;
    },
    opts?: RequestOptions,
  ): Promise<IssueAlertRuleList> {
    const page = await this.listIssueAlertRulesPage(params, opts);
    return page.rules;
  }

  async listIssueAlertRulesPage(
    {
      organizationSlug,
      projectSlug,
      query,
      cursor,
      limit,
    }: {
      organizationSlug: string;
      projectSlug?: string | undefined;
      query?: string | undefined;
      cursor?: string | undefined;
      limit?: number;
    },
    opts?: RequestOptions,
  ): Promise<{ rules: IssueAlertRuleList; nextCursor: string | null }> {
    const { data, response } = await listOrganizationWorkflows({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/workflows/`,
        opts?.host,
      ),
      path: { organization_id_or_slug: organizationSlug },
      query: omitUndefined({
        sortBy: "-id",
        project: projectSlug ? [projectSlug] : undefined,
        query: query ? formatWorkflowNameQuery(query) : undefined,
        cursor: cursor || undefined,
        per_page: limit,
      }),
      throwOnError: true,
    });
    const rules = IssueAlertRuleListSchema.parse(data);
    const targetLimit = limit ?? 100;
    return {
      rules: rules.slice(0, targetLimit),
      nextCursor: rules.length > targetLimit ? null : nextPageCursor(response),
    };
  }

  async getIssueAlertRule(
    {
      organizationSlug,
      projectSlug,
      ruleId,
    }: {
      organizationSlug: string;
      projectSlug?: string | undefined;
      ruleId: string | number;
    },
    opts?: RequestOptions,
  ): Promise<IssueAlertRule> {
    // Workflow list ID filters override project filters. Verify the association explicitly.
    if (projectSlug) {
      const [project, scope] = await Promise.all([
        this.getProject(
          { organizationSlug, projectSlugOrId: projectSlug },
          opts,
        ),
        this.getAlertRuleProjectScope({ organizationSlug, ruleId }, opts),
      ]);
      if (
        !scope.includesAllProjects &&
        !scope.projectIds.includes(String(project.id))
      ) {
        throw new ApiNotFoundError(
          "Workflow not found in this project",
          undefined,
          undefined,
          "workflow",
          String(ruleId),
        );
      }
    }

    const { data } = await getOrganizationWorkflow({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/workflows/${ruleId}/`,
        opts?.host,
      ),
      path: {
        organization_id_or_slug: organizationSlug,
        workflow_id: Number(ruleId),
      },
      throwOnError: true,
    });
    return IssueAlertRuleSchema.parse(data);
  }

  /** Private Sentry endpoint: keep the complete association check separate from filtered lists. */
  async getAlertRuleProjectScope(
    {
      organizationSlug,
      ruleId,
    }: { organizationSlug: string; ruleId: string | number },
    opts?: RequestOptions,
  ): Promise<AlertRuleProjectScope> {
    const body = await this.requestJSON(
      apiPath`/organizations/${organizationSlug}/workflows/${ruleId}/project-scope/`,
      undefined,
      opts,
    );
    return AlertRuleProjectScopeSchema.parse(body);
  }

  async getDetectorForAlertRule(
    {
      organizationSlug,
      alertRuleId,
    }: { organizationSlug: string; alertRuleId: string | number },
    opts?: RequestOptions,
  ): Promise<string> {
    const query = new URLSearchParams({ alert_rule_id: String(alertRuleId) });
    const body = await this.requestJSON(
      `${apiPath`/organizations/${organizationSlug}/alert-rule-detector/`}?${query}`,
      undefined,
      opts,
    );
    return z.object({ detectorId: z.string() }).parse(body).detectorId;
  }

  async getDetector(
    {
      organizationSlug,
      detectorId,
    }: { organizationSlug: string; detectorId: string | number },
    opts?: RequestOptions,
  ): Promise<Detector> {
    const { data } = await getOrganizationDetector({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/detectors/${detectorId}/`,
        opts?.host,
      ),
      path: {
        organization_id_or_slug: organizationSlug,
        detector_id: Number(detectorId),
      },
      throwOnError: true,
    });
    return DetectorSchema.parse(data);
  }

  /** The one wrapper for `POST /projects/{project}/detectors/`, any type. */
  async createDetector(
    {
      organizationSlug,
      projectSlug,
      body,
    }: {
      organizationSlug: string;
      projectSlug: string;
      body: MetricMonitorCreate | Record<string, unknown>;
    },
    opts?: RequestOptions,
  ): Promise<Detector> {
    const response = await this.requestJSON(
      apiPath`/organizations/${organizationSlug}/projects/${projectSlug}/detectors/`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
      opts,
    );
    return DetectorSchema.parse(response);
  }

  async updateMetricMonitor(
    {
      organizationSlug,
      monitorId,
      body,
    }: {
      organizationSlug: string;
      monitorId: string | number;
      body: MetricMonitorUpdate;
    },
    opts?: RequestOptions,
  ): Promise<Detector> {
    const response = await this.requestJSON(
      apiPath`/organizations/${organizationSlug}/detectors/${monitorId}/`,
      {
        method: "PUT",
        body: JSON.stringify(body),
      },
      opts,
    );
    return DetectorSchema.parse(response);
  }

  async deleteMetricMonitor(
    {
      organizationSlug,
      monitorId,
    }: {
      organizationSlug: string;
      monitorId: string | number;
    },
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      apiPath`/organizations/${organizationSlug}/detectors/${monitorId}/`,
      { method: "DELETE" },
      opts,
    );
  }

  async listDetectorsPage(
    {
      organizationSlug,
      projectId,
      types,
      query,
      cursor,
      limit = 25,
    }: {
      organizationSlug: string;
      projectId?: string | undefined;
      types?: string[] | undefined;
      query?: string | undefined;
      cursor?: string | undefined;
      limit?: number | undefined;
    },
    opts?: RequestOptions,
  ): Promise<{ detectors: Detector[]; nextCursor: string | null }> {
    const { data, response } = await listOrganizationDetectors({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/detectors/`,
        opts?.host,
      ),
      path: { organization_id_or_slug: organizationSlug },
      query: omitUndefined({
        project: [projectId ?? "-1"],
        type: types,
        query: query || undefined,
        cursor: cursor || undefined,
        per_page: limit,
      }),
      throwOnError: true,
    });
    return {
      detectors: serializedList(DetectorSchema).parse(data),
      nextCursor: nextPageCursor(response),
    };
  }

  async listAvailableAlertActionsPage(
    {
      organizationSlug,
      types,
      cursor,
      limit = 25,
    }: {
      organizationSlug: string;
      types?: string[] | undefined;
      cursor?: string | undefined;
      limit?: number;
    },
    opts?: RequestOptions,
  ): Promise<{ actions: AlertActionOption[]; nextCursor: string | null }> {
    const search = new URLSearchParams({ per_page: String(limit) });
    for (const type of types ?? []) {
      search.append("type", type);
    }
    if (cursor) search.set("cursor", cursor);
    const response = await this.request(
      // oxlint-disable-next-line toolkit/use-generated-operation -- fetchOrganizationAvailableActions lacks per_page and cursor, which Sentry pages by
      `${apiPath`/organizations/${organizationSlug}/available-actions/`}?${search}`,
      undefined,
      opts,
    );
    return {
      actions: z
        .array(AlertActionOptionSchema)
        .parse(await readJsonResponse(response)),
      nextCursor: nextPageCursor(response),
    };
  }

  async listAlertConditionsPage(
    {
      organizationSlug,
      group,
      cursor,
      limit = 25,
    }: {
      organizationSlug: string;
      group: "workflow_trigger" | "action_filter";
      cursor?: string | undefined;
      limit?: number;
    },
    opts?: RequestOptions,
  ): Promise<{
    conditions: AlertConditionOption[];
    nextCursor: string | null;
  }> {
    const search = new URLSearchParams({ group, per_page: String(limit) });
    if (cursor) search.set("cursor", cursor);
    const response = await this.request(
      `${apiPath`/organizations/${organizationSlug}/data-conditions/`}?${search}`,
      undefined,
      opts,
    );
    return {
      conditions: z
        .array(AlertConditionOptionSchema)
        .parse(await readJsonResponse(response)),
      nextCursor: nextPageCursor(response),
    };
  }

  async createAlertRule(
    {
      organizationSlug,
      body,
    }: {
      organizationSlug: string;
      body: AlertRuleCreate;
    },
    opts?: RequestOptions,
  ): Promise<IssueAlertRule> {
    const response = await this.requestJSON(
      apiPath`/organizations/${organizationSlug}/workflows/`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
      opts,
    );
    return IssueAlertRuleSchema.parse(response);
  }

  async updateAlertRule(
    {
      organizationSlug,
      ruleId,
      body,
    }: {
      organizationSlug: string;
      ruleId: string | number;
      body: AlertRuleUpdate;
    },
    opts?: RequestOptions,
  ): Promise<IssueAlertRule> {
    const response = await this.requestJSON(
      apiPath`/organizations/${organizationSlug}/workflows/${ruleId}/`,
      {
        method: "PUT",
        body: JSON.stringify(body),
      },
      opts,
    );
    return IssueAlertRuleSchema.parse(response);
  }

  async deleteAlertRule(
    {
      organizationSlug,
      ruleId,
    }: {
      organizationSlug: string;
      ruleId: string | number;
    },
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      apiPath`/organizations/${organizationSlug}/workflows/${ruleId}/`,
      { method: "DELETE" },
      opts,
    );
  }

  /**
   * Lists teams assigned to a project.
   *
   * @param params Query parameters
   * @param params.organizationSlug Organization identifier
   * @param params.projectSlug Project identifier
   * @param opts Request options
   * @returns Array of teams assigned to the project
   */
  async listProjectTeams(
    {
      organizationSlug,
      projectSlug,
    }: {
      organizationSlug: string;
      projectSlug: string;
    },
    opts?: RequestOptions,
  ): Promise<TeamList> {
    return await listProjectTeams(
      this.target(opts?.host),
      { organizationSlug, projectSlug },
      TeamListSchema,
    );
  }

  /**
   * Lists the organization members on any team assigned to a project: the
   * users an issue in the project can be assigned to. Includes pending
   * invites, which have no user. The endpoint is not paginated.
   */
  async listProjectMembers(
    {
      organizationSlug,
      projectSlug,
    }: {
      organizationSlug: string;
      projectSlug: string;
    },
    opts?: RequestOptions,
  ): Promise<ProjectMemberList> {
    const { data } = await listProjectMembers({
      client: this.sdkClient(
        apiPath`/projects/${organizationSlug}/${projectSlug}/members/`,
        opts?.host,
      ),
      path: {
        organization_id_or_slug: organizationSlug,
        project_id_or_slug: projectSlug,
      },
      throwOnError: true,
    });
    return ProjectMemberListSchema.parse(data);
  }

  /**
   * Assigns a team to a project.
   *
   * @param params Assignment parameters
   * @param params.organizationSlug Organization identifier
   * @param params.projectSlug Project identifier
   * @param params.teamSlug Team identifier to assign
   * @param opts Request options
   */
  async addTeamToProject(
    {
      organizationSlug,
      projectSlug,
      teamSlug,
    }: {
      organizationSlug: string;
      projectSlug: string;
      teamSlug: string;
    },
    opts?: RequestOptions,
  ): Promise<void> {
    await addProjectTeam(this.target(opts?.host), {
      organizationSlug,
      projectSlug,
      teamSlug,
    });
  }

  /**
   * Removes a team from a project.
   *
   * @param params Assignment parameters
   * @param params.organizationSlug Organization identifier
   * @param params.projectSlug Project identifier
   * @param params.teamSlug Team identifier to remove
   * @param opts Request options
   */
  async removeTeamFromProject(
    {
      organizationSlug,
      projectSlug,
      teamSlug,
    }: {
      organizationSlug: string;
      projectSlug: string;
      teamSlug: string;
    },
    opts?: RequestOptions,
  ): Promise<void> {
    await removeProjectTeam(this.target(opts?.host), {
      organizationSlug,
      projectSlug,
      teamSlug,
    });
  }

  /**
   * Creates a new client key (DSN) for a project.
   *
   * Client keys are used to identify and authenticate SDK requests to Sentry.
   *
   * @param params Key creation parameters
   * @param params.organizationSlug Organization identifier
   * @param params.projectSlug Project identifier
   * @param params.name Human-readable name for the key (optional)
   * @param opts Request options
   * @returns Created client key with DSN information
   *
   * @example
   * ```typescript
   * const key = await apiService.createClientKey({
   *   organizationSlug: "my-org",
   *   projectSlug: "my-project",
   *   name: "Production"
   * });
   * console.log(`DSN: ${key.dsn.public}`);
   * ```
   */
  async createClientKey(
    {
      organizationSlug,
      projectSlug,
      name,
    }: {
      organizationSlug: string;
      projectSlug: string;
      name?: string;
    },
    opts?: RequestOptions,
  ): Promise<ClientKey> {
    return await createClientKey(
      this.target(opts?.host),
      omitUndefined({ organizationSlug, projectSlug, name }),
      ClientKeySchema,
    );
  }

  /**
   * Updates a client key (DSN) for a project.
   *
   * @param params Key update parameters
   * @param params.organizationSlug Organization identifier
   * @param params.projectSlug Project identifier
   * @param params.keyId The ID of the key to update
   * @param params.name Human-readable name for the key (optional)
   * @param params.isActive Activate or deactivate the client key (optional)
   * @param params.rateLimit Applies a rate limit to cap the number of errors accepted during a given time window (optional, null to disable)
   * @param params.browserSdkVersion Sentry Javascript SDK version to use (optional)
   * @param params.dynamicSdkLoaderOptions Configures options for the Javascript Loader Script (optional)
   * @param opts Request options
   * @returns Updated client key with DSN information
   */
  async updateClientKey(
    params: UpdateClientKeyParams,
    opts?: RequestOptions,
  ): Promise<ClientKey> {
    return await updateClientKey(
      this.target(opts?.host),
      params,
      ClientKeySchema,
    );
  }

  /**
   * Lists all client keys (DSNs) for a project.
   *
   * @param params Query parameters
   * @param params.organizationSlug Organization identifier
   * @param params.projectSlug Project identifier
   * @param opts Request options
   * @returns Array of client keys with DSN information
   */
  async listClientKeys(
    {
      organizationSlug,
      projectSlug,
    }: {
      organizationSlug: string;
      projectSlug: string;
    },
    opts?: RequestOptions,
  ): Promise<ClientKeyList> {
    return await listClientKeys(
      this.target(opts?.host),
      { organizationSlug, projectSlug },
      ClientKeyListSchema,
    );
  }

  /**
   * Lists releases for an organization or specific project.
   *
   * @param params Query parameters
   * @param params.organizationSlug Organization identifier
   * @param params.projectSlug Project identifier (optional, scopes to specific project)
   * @param params.query Search query for filtering releases
   * @param opts Request options
   * @returns Array of releases with deployment and commit information
   *
   * @example
   * ```typescript
   * // All releases for organization
   * const releases = await apiService.listReleases({
   *   organizationSlug: "my-org"
   * });
   *
   * // Search for specific version
   * const filtered = await apiService.listReleases({
   *   organizationSlug: "my-org",
   *   query: "v1.2.3"
   * });
   * ```
   */
  async listReleases(
    {
      organizationSlug,
      projectSlug,
      query,
      limit,
    }: {
      organizationSlug: string;
      projectSlug?: string | undefined;
      query?: string | undefined;
      limit?: number;
    },
    opts?: RequestOptions,
  ): Promise<ReleaseList> {
    return await listReleases(
      this.target(opts?.host),
      omitUndefined({ organizationSlug, projectSlug, query, limit }),
      ReleaseListSchema,
    );
  }

  async getReleaseDetails(
    {
      organizationSlug,
      releaseVersion,
      projectSlugOrId,
      includeHealth,
    }: {
      organizationSlug: string;
      releaseVersion: string;
      projectSlugOrId?: string | undefined;
      includeHealth?: boolean;
    },
    opts?: RequestOptions,
  ): Promise<ReleaseDetails> {
    return await getRelease(
      this.target(opts?.host),
      omitUndefined({
        organizationSlug,
        releaseVersion,
        projectSlugOrId,
        includeHealth,
      }),
      ReleaseDetailsSchema,
    );
  }

  async listReleaseDeploys(
    {
      organizationSlug,
      releaseVersion,
      projectSlugOrId,
      limit,
    }: {
      organizationSlug: string;
      releaseVersion: string;
      projectSlugOrId?: string | undefined;
      limit?: number;
    },
    opts?: RequestOptions,
  ): Promise<DeployList> {
    return await listReleaseDeploys(
      this.target(opts?.host),
      omitUndefined({
        organizationSlug,
        releaseVersion,
        projectSlugOrId,
        limit,
      }),
      DeployListSchema,
    );
  }

  async listReleaseCommits(
    {
      organizationSlug,
      releaseVersion,
      projectSlugOrId,
      limit,
    }: {
      organizationSlug: string;
      releaseVersion: string;
      projectSlugOrId?: string | undefined;
      limit?: number;
    },
    opts?: RequestOptions,
  ): Promise<CommitList> {
    return await listReleaseCommits(
      this.target(opts?.host),
      omitUndefined({
        organizationSlug,
        releaseVersion,
        projectSlugOrId,
        limit,
      }),
      CommitListSchema,
    );
  }

  /**
   * Retrieves the current suspect commit for the event's issue, grouped by committer.
   * This reflects the issue's current suspect commit, not its state when the event occurred.
   * Unlike release commits, this response actually populates `suspectCommitType`.
   */
  async getEventCommitters(
    {
      organizationSlug,
      projectSlug,
      eventId,
    }: {
      organizationSlug: string;
      projectSlug: string;
      eventId: string;
    },
    opts?: RequestOptions,
  ): Promise<CommitterList> {
    const { committers } = await getEventCommitters(
      this.target(opts?.host),
      { organizationSlug, projectSlug, eventId },
      CommittersResponseSchema,
    );
    return committers;
  }

  async listMonitors(
    {
      organizationSlug,
      projectSlug,
      environment,
      owner,
      query,
      limit,
    }: {
      organizationSlug: string;
      projectSlug?: string | undefined;
      environment?: string | undefined;
      owner?: string | undefined;
      query?: string | undefined;
      limit?: number;
    },
    opts?: RequestOptions,
  ): Promise<MonitorList> {
    return await listMonitors(
      this.target(opts?.host),
      omitUndefined({
        organizationSlug,
        projectSlug,
        environment,
        owner,
        query,
        limit,
      }),
      MonitorListSchema,
    );
  }

  async getMonitorDetails(
    {
      organizationSlug,
      projectSlug,
      monitorSlug,
      environment,
    }: {
      organizationSlug: string;
      projectSlug?: string | undefined;
      monitorSlug: string;
      environment?: string | undefined;
    },
    opts?: RequestOptions,
  ): Promise<Monitor> {
    return await getMonitor(
      this.target(opts?.host),
      omitUndefined({
        organizationSlug,
        projectSlug,
        monitorSlug,
        environment,
      }),
      MonitorSchema,
    );
  }

  /**
   * Create a cron monitor through the detectors API, as the Sentry UI does.
   * Unlike the legacy `POST /organizations/{org}/monitors/`, this path records
   * the acting user as the detector's creator and can connect Alerts.
   *
   * POST /organizations/{org}/projects/{project}/detectors/
   * Source: src/sentry/monitors/validators.py (MonitorIncidentDetectorValidator,
   * MonitorDataSourceValidator, ConfigValidator)
   *
   * Returns the created Monitor, which Sentry serializes as the detector's
   * `dataSources[0].queryObj`.
   */
  async createMonitor(
    {
      organizationSlug,
      projectSlug,
      name,
      slug,
      status,
      owner,
      workflowIds,
      config,
    }: {
      organizationSlug: string;
      projectSlug: string;
      name: string;
      slug?: string | undefined;
      status?: "active" | "disabled" | undefined;
      owner?: string | undefined;
      workflowIds?: string[] | undefined;
      config: {
        schedule_type: "crontab" | "interval";
        schedule: string | [number, string];
        checkin_margin?: number;
        max_runtime?: number;
        timezone?: string;
        failure_issue_threshold?: number;
        recovery_threshold?: number;
      };
    },
    opts?: RequestOptions,
  ): Promise<{ detector: Detector; monitor: Monitor }> {
    const detector = await this.createDetector(
      {
        organizationSlug,
        projectSlug,
        body: {
          type: "monitor_check_in_failure",
          name,
          ...(owner !== undefined && { owner }),
          ...(workflowIds !== undefined && { workflowIds }),
          dataSources: [
            {
              name,
              config,
              ...(slug !== undefined && { slug }),
              ...(status !== undefined && { status }),
              ...(owner !== undefined && { owner }),
            },
          ],
        },
      },
      opts,
    );
    return {
      detector,
      monitor: MonitorSchema.parse(detector.dataSources?.[0]?.["queryObj"]),
    };
  }

  /**
   * Schedule deletion of a cron monitor environment. Returns 202 with no body.
   * Source: src/sentry/monitors/endpoints/project_monitor_environment_details.py
   */
  async deleteMonitorEnvironment(
    {
      organizationSlug,
      projectSlug,
      monitorSlug,
      environment,
    }: {
      organizationSlug: string;
      projectSlug: string;
      monitorSlug: string;
      environment: string;
    },
    opts?: RequestOptions,
  ): Promise<void> {
    await deleteMonitorEnvironment(this.target(opts?.host), {
      organizationSlug,
      projectSlug,
      monitorSlug,
      environment,
    });
  }

  async listMonitorCheckIns(
    {
      organizationSlug,
      projectSlug,
      monitorSlug,
      environment,
      statsPeriod,
      start,
      end,
      limit,
    }: {
      organizationSlug: string;
      projectSlug?: string | undefined;
      monitorSlug: string;
      environment?: string | undefined;
      statsPeriod?: string | undefined;
      start?: string | undefined;
      end?: string | undefined;
      limit?: number;
    },
    opts?: RequestOptions,
  ): Promise<MonitorCheckInList> {
    return await listMonitorCheckIns(
      this.target(opts?.host),
      omitUndefined({
        organizationSlug,
        projectSlug,
        monitorSlug,
        environment,
        statsPeriod,
        start,
        end,
        limit,
      }),
      MonitorCheckInListSchema,
    );
  }

  async getMonitorStats(
    {
      organizationSlug,
      projectSlug,
      monitorSlug,
      environment,
      statsPeriod,
      start,
      end,
      rollup,
    }: {
      organizationSlug: string;
      projectSlug?: string | undefined;
      monitorSlug: string;
      environment?: string | undefined;
      statsPeriod?: string | undefined;
      start?: string | undefined;
      end?: string | undefined;
      rollup?: number | undefined;
    },
    opts?: RequestOptions,
  ): Promise<MonitorStats> {
    return await getMonitorStats(
      this.target(opts?.host),
      omitUndefined({
        organizationSlug,
        projectSlug,
        monitorSlug,
        environment,
        statsPeriod,
        start,
        end,
        rollup,
      }),
      MonitorStatsSchema,
    );
  }

  /**
   * List uptime monitors for an organization. The endpoint filters by
   * numeric project ID, so a project slug is looked up first.
   */
  async listUptimeMonitors(
    {
      organizationSlug,
      projectSlug,
      environment,
      owner,
      query,
      limit,
    }: {
      organizationSlug: string;
      projectSlug?: string | undefined;
      environment?: string | undefined;
      owner?: string | undefined;
      query?: string | undefined;
      limit?: number;
    },
    opts?: RequestOptions,
  ): Promise<UptimeMonitorList> {
    const projectId = projectSlug
      ? String(
          (
            await this.getProject(
              { organizationSlug, projectSlugOrId: projectSlug },
              opts,
            )
          ).id,
        )
      : undefined;
    return await listUptimeMonitors(
      this.target(opts?.host),
      omitUndefined({
        organizationSlug,
        projectId,
        environment,
        owner,
        query,
        limit,
      }),
      UptimeMonitorListSchema,
    );
  }

  async getUptimeMonitorDetails(
    params: {
      organizationSlug: string;
      projectSlug: string;
      uptimeMonitorId: string;
    },
    opts?: RequestOptions,
  ): Promise<UptimeMonitor> {
    return await getUptimeMonitor(
      this.target(opts?.host),
      params,
      UptimeMonitorSchema,
    );
  }

  /** List a monitor's checks in a time range, 24 hours by default. */
  async listUptimeMonitorChecks(
    params: {
      organizationSlug: string;
      projectSlug: string;
      uptimeMonitorId: string;
      statsPeriod?: string | undefined;
      start?: string | undefined;
      end?: string | undefined;
      limit?: number;
    },
    opts?: RequestOptions,
  ): Promise<UptimeCheckList> {
    return await listUptimeMonitorChecks(
      this.target(opts?.host),
      omitUndefined(params),
      UptimeCheckListSchema,
    );
  }

  /**
   * Check counts for one uptime monitor in a time range, or null when the
   * response has no entry for it. Query params verified from
   * OrganizationUptimeSummaryEndpoint (`uptimeDetectorId`, plus the standard
   * `statsPeriod` or `start` and `end`).
   */
  async getUptimeMonitorSummary(
    {
      organizationSlug,
      uptimeMonitorId,
      statsPeriod,
      start,
      end,
    }: {
      organizationSlug: string;
      uptimeMonitorId: string;
      statsPeriod?: string | undefined;
      start?: string | undefined;
      end?: string | undefined;
    },
    opts?: RequestOptions,
  ): Promise<UptimeSummary | null> {
    const query = new URLSearchParams({ uptimeDetectorId: uptimeMonitorId });
    if (statsPeriod) query.set("statsPeriod", statsPeriod);
    if (start) query.set("start", start);
    if (end) query.set("end", end);
    const body = await this.requestJSON(
      `${apiPath`/organizations/${organizationSlug}/uptime-summary/`}?${query}`,
      undefined,
      opts,
    );
    return UptimeSummaryMapSchema.parse(body)[uptimeMonitorId] ?? null;
  }

  /**
   * Body fields verified from UptimeMonitorValidator (camelCase via
   * CamelSnakeSerializer).
   */
  async createUptimeMonitor(
    params: {
      organizationSlug: string;
      projectSlug: string;
      name: string;
      url: string;
      intervalSeconds: number;
      timeoutMs: number;
    } & UptimeMonitorFields,
    opts?: RequestOptions,
  ): Promise<UptimeMonitor> {
    return await createUptimeMonitor(
      this.target(opts?.host),
      params,
      UptimeMonitorSchema,
    );
  }

  async updateUptimeMonitor(
    params: {
      organizationSlug: string;
      projectSlug: string;
      uptimeMonitorId: string;
    } & UptimeMonitorFields,
    opts?: RequestOptions,
  ): Promise<UptimeMonitor> {
    return await updateUptimeMonitor(
      this.target(opts?.host),
      params,
      UptimeMonitorSchema,
    );
  }

  /** Returns 202 with no body; a 404 counts as already deleted. */
  async deleteUptimeMonitor(
    params: {
      organizationSlug: string;
      projectSlug: string;
      uptimeMonitorId: string;
    },
    opts?: RequestOptions,
  ): Promise<void> {
    await deleteUptimeMonitor(this.target(opts?.host), params);
  }

  /**
   * Lists available tags for search queries.
   *
   * Tags represent indexed fields that can be used in Sentry search queries.
   *
   * @param params Query parameters
   * @param params.organizationSlug Organization identifier
   * @param params.dataset Dataset to query tags for ("events", "errors", "replays", or "search_issues")
   * @param params.project Numeric project ID to filter tags
   * @param params.statsPeriod Time range for tag statistics (e.g., "24h", "7d")
   * @param params.useCache Whether to use cached results
   * @param params.useFlagsBackend Whether to use flags backend features
   * @param opts Request options
   * @returns Array of available tags with metadata
   *
   * @example
   * ```typescript
   * const tags = await apiService.listTags({
   *   organizationSlug: "my-org",
   *   dataset: "events",
   *   project: "123456",
   *   statsPeriod: "24h",
   *   useCache: true
   * });
   * tags.forEach(tag => console.log(`${tag.key}: ${tag.name}`));
   * ```
   */
  async listTags(
    {
      organizationSlug,
      dataset,
      project,
      statsPeriod,
      start,
      end,
      useCache,
      useFlagsBackend,
    }: {
      organizationSlug: string;
      dataset?: "events" | "replays" | "search_issues";
      project?: string | undefined;
      statsPeriod?: string | undefined;
      start?: string | undefined;
      end?: string | undefined;
      useCache?: boolean;
      useFlagsBackend?: boolean;
    },
    opts?: RequestOptions,
  ): Promise<TagList> {
    const flag = (value: boolean | undefined) =>
      value === undefined ? undefined : value ? ("1" as const) : ("0" as const);
    const { data } = await listOrganizationTags({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/tags/`,
        opts?.host,
      ),
      path: { organization_id_or_slug: organizationSlug },
      query: omitUndefined({
        dataset,
        project: project ? [project] : undefined,
        use_cache: flag(useCache),
        useFlagsBackend: flag(useFlagsBackend),
        ...timeQuery(statsPeriod, start, end),
      }),
      throwOnError: true,
    });
    return TagListSchema.parse(data);
  }

  async searchReplays(
    params: {
      organizationSlug: string;
      query?: string;
      limit?: number;
      projectId?: string | undefined;
      sort?: string;
      environment?: string | string[] | undefined;
      statsPeriod?: string;
      start?: string;
      end?: string;
      fields?: string[];
    },
    opts?: RequestOptions,
  ): Promise<ReplayList> {
    const response = await searchReplays(
      this.target(opts?.host),
      omitUndefined(params),
      ReplayListResponseSchema,
    );
    return response.data;
  }

  /**
   * Lists trace item attributes available for search queries.
   *
   * Returns all available fields/attributes that can be used in event searches,
   * including both built-in fields and custom tags.
   *
   * @param params Query parameters
   * @param params.organizationSlug Organization identifier
   * @param params.itemType Item type to query attributes for ("spans", "logs", or "tracemetrics")
   * @param params.project Numeric project ID to filter attributes
   * @param params.statsPeriod Time range for attribute statistics (e.g., "24h", "7d")
   * @param params.attributeTypes Optional attribute types to keep in the response
   * @param opts Request options
   * @returns Array of available attributes with metadata including type
   */
  async listTraceItemAttributes(
    {
      organizationSlug,
      itemType = "spans",
      project,
      statsPeriod,
      start,
      end,
      attributeTypes,
      substringMatch,
      query,
      context,
    }: {
      organizationSlug: string;
      itemType?: TraceItemType;
      project?: string | undefined;
      statsPeriod?: string | undefined;
      start?: string | undefined;
      end?: string | undefined;
      attributeTypes?: TraceItemAttributeType[] | undefined;
      substringMatch?: string | undefined;
      query?: string | undefined;
      context?: boolean | undefined;
    },
    opts?: RequestOptions,
  ): Promise<TraceItemAttribute[]> {
    const attributes = await this.fetchTraceItemAttributes(
      organizationSlug,
      itemType,
      project,
      statsPeriod,
      start,
      end,
      substringMatch,
      query,
      context,
      opts,
    );

    if (!attributeTypes || attributeTypes.length === 0) {
      return attributes;
    }

    const allowedTypes = new Set(attributeTypes);
    return attributes.filter((attribute) => allowedTypes.has(attribute.type));
  }

  /**
   * Get one attribute's details across the trace item datasets it was found
   * in: its context, per-dataset stats, and Sentry convention changelog.
   *
   * Throws `ApiNotFoundError` when the attribute isn't found, when there are
   * no projects, or when the org lacks `organizations:attribute-management`.
   *
   * @param params Query parameters
   * @param params.organizationSlug Organization identifier
   * @param parmas.attributeName Name of the attribute to query for
   * @param params.attributeType The data type of the attribute
   * @param params.attributeSource Source of the attribute's defintion
   * @param params.projectId Numeric project ID to filter attributes
   * @param params.statsPeriod Time range for attribute statistics (e.g., "24h", "7d")
   * @param params.start Start time for time range
   * @param params.end End time for time range
   * @param opts Request options
   * @returns Attribute details with additional context data
   */
  async getTraceItemAttributeDetails(
    {
      organizationSlug,
      attributeName,
      attributeType,
      attributeSource,
      projectId,
      statsPeriod,
      start,
      end,
    }: {
      organizationSlug: string;
      attributeName: string;
      attributeType: TraceItemAttributeType;
      attributeSource: TraceItemAttributeSource;
      projectId?: string | undefined;
      statsPeriod?: string | undefined;
      start?: string | undefined;
      end?: string | undefined;
    },
    opts?: RequestOptions,
  ): Promise<TraceItemAttributeDetails> {
    const { data } = await retrieveOrganizationTraceItemAttributeDetails({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/trace-items/attributes/details/`,
        opts?.host,
      ),
      path: { organization_id_or_slug: organizationSlug },
      query: omitUndefined({
        attributeName,
        attributeType,
        attributeSource: attributeSource.source_type,
        project: projectId ? [projectId] : undefined,
        ...timeQuery(statsPeriod, start, end),
      }),
      throwOnError: true,
    });
    return TraceItemAttributeDetailsSchema.parse(data);
  }

  /**
   * Create or update the context (a brief description, notes, and example
   * values) saved for a custom attribute in one or more datasets, scoped to
   * one project or the whole organization.
   *
   * Sentry saves every dataset or none. It answers 400 when any dataset is
   * rejected: for Sentry-defined attributes and for attributes it hasn't seen
   * in that dataset's stored data. It answers 404 when the org lacks the logs,
   * explore, or trace metrics features.
   *
   * @param params Update parameters
   * @param params.organizationSlug Organization identifier
   * @param params.attributeKey The custom attribute's key
   * @param params.datasets Trace item datasets to save the same context in
   * @param params.attributeType The attribute's stored type
   * @param params.project Project ID or slug, or `-1` for the whole organization
   * @param params.brief Short description, at most 280 characters
   * @param params.additionalContext Longer notes; `null` clears them, omit to keep them
   * @param params.examples Example values; omit to keep the stored ones
   * @param opts Request options
   * @returns The saved context for each dataset, in the order sent
   */
  async updateTraceItemAttributeContext(
    params: {
      organizationSlug: string;
      attributeKey: string;
      datasets: [TraceItemType, ...TraceItemType[]];
      // Sentry only stores context for these types.
      attributeType: Exclude<TraceItemAttributeType, "array">;
      project: string;
      brief?: string;
      additionalContext?: string | null | undefined;
      examples?: string[] | undefined;
    },
    opts?: RequestOptions,
  ): Promise<TraceItemAttributeSavedContext[]> {
    const {
      organizationSlug,
      attributeKey,
      datasets,
      attributeType,
      project,
      brief,
      additionalContext,
      examples,
    } = params;
    const contextPath = apiPath`/organizations/${organizationSlug}/trace-items/attributes/${attributeKey}/context/`;

    // Always `datasets`, even for one, so Sentry always answers with a list.
    // Sentry keeps the stored value of any optional field left out.
    const updateData: {
      datasets: TraceItemType[];
      attributeType: string;
      brief?: string;
      additionalContext?: string | null;
      examples?: string[];
    } = { datasets, attributeType };
    if (additionalContext !== undefined) {
      updateData.additionalContext = additionalContext;
    }
    if (brief !== undefined) {
      updateData.brief = brief;
    }
    if (examples !== undefined) updateData.examples = examples;

    const queryParams = new URLSearchParams({ project });
    let body: unknown;
    try {
      body = await this.requestJSON(
        `${contextPath}?${queryParams.toString()}`,
        {
          method: "PUT",
          body: JSON.stringify(updateData),
        },
        opts,
      );
    } catch (error) {
      if (error instanceof ApiNotFoundError && !error.detail) {
        throw new ApiNotFoundError(
          "This organization can't store attribute context. Context editing is not enabled for this organization OR this organization does not have traces, logs or metrics set up.",
        );
      }
      throw error;
    }
    return TraceItemAttributeSavedContextListSchema.parse(body).contexts;
  }

  /**
   * Delete the context saved for a custom attribute from one or more
   * datasets, scoped to one project or the whole organization. Deleting a
   * project's context makes the attribute fall back to any org-wide context.
   *
   * It answers 400 for Sentry-defined attributes, and 404 when there
   * is no context for the attribute name/type in the provided project scope
   * or when the org lacks the logs, explore, or trace metrics features.
   * Otherwise it deletes what it finds and answers
   * 204, or 200 listing the datasets that had no context.
   *
   * @param params Delete parameters
   * @param params.organizationSlug Organization identifier
   * @param params.attributeKey The custom attribute's key
   * @param params.datasets Trace item datasets to delete the context from
   * @param params.attributeType The attribute's stored type
   * @param params.project Project ID or slug, or `-1` for the whole organization
   * @param opts Request options
   * @returns The datasets that had no context to delete, if any
   */
  async deleteTraceItemAttributeContext(
    {
      organizationSlug,
      attributeKey,
      datasets,
      attributeType,
      project,
    }: {
      organizationSlug: string;
      attributeKey: string;
      datasets: [TraceItemType, ...TraceItemType[]];
      attributeType: Exclude<TraceItemAttributeType, "array">;
      project: string;
    },
    opts?: RequestOptions,
  ): Promise<TraceItemAttributeDeleteContextResponse> {
    const queryParams = new URLSearchParams({ project, attributeType });
    for (const dataset of datasets) queryParams.append("dataset", dataset);
    let response: Response;
    try {
      response = await this.request(
        apiPath`/organizations/${organizationSlug}/trace-items/attributes/${attributeKey}/context/` +
          `?${queryParams.toString()}`,
        { method: "DELETE" },
        opts,
      );
    } catch (error) {
      if (error instanceof ApiNotFoundError && !error.detail) {
        throw new ApiNotFoundError(
          "This organization can't delete attribute context. Context editing is not enabled for this organization OR this organization does not have traces, logs or metrics set up.",
        );
      }
      throw error;
    }
    if (response.status === 204) return {};
    return TraceItemAttributeDeleteContextSchema.parse(
      await readJsonResponse(response),
    );
  }

  async validateEvents(
    {
      organizationSlug,
      dataset = "spans",
      fields,
      query,
      orderby,
      project,
      environment,
      statsPeriod,
      start,
      end,
    }: {
      organizationSlug: string;
      dataset?: EventsDataset;
      fields?: string[];
      query?: string;
      orderby?: string[];
      project?: string | undefined;
      environment?: string | string[] | undefined;
      statsPeriod?: string | undefined;
      start?: string | undefined;
      end?: string | undefined;
    },
    opts?: RequestOptions,
  ): Promise<EventsValidationResult> {
    const queryParams = new URLSearchParams();
    queryParams.set("dataset", normalizeEventsDataset(dataset));
    if (project) {
      queryParams.set("project", project);
    }
    if (query) {
      queryParams.set("query", query);
    }
    if (environment) {
      const environments = Array.isArray(environment)
        ? environment
        : [environment];
      for (const value of environments) {
        queryParams.append("environment", value);
      }
    }
    applyTimeParams(queryParams, statsPeriod, start, end);
    for (const field of fields ?? []) {
      queryParams.append("field", field);
    }
    for (const value of orderby ?? []) {
      queryParams.append("orderby", value);
    }

    const response = await this.request(
      // oxlint-disable-next-line toolkit/use-generated-operation -- reads 400 bodies as validation results (allowStatuses); the operation lacks orderby
      apiPath`/organizations/${organizationSlug}/events/validate/` +
        `?${queryParams.toString()}`,
      undefined,
      { ...opts, allowStatuses: [400] },
    );
    // The endpoint can reject with an empty or non-JSON 400, such as when its
    // feature gate is unavailable. That is still a client error, not a server bug.
    const contentType = response.headers.get("content-type");
    if (response.status === 400 && !contentType?.includes("application/json")) {
      const text = await response.text();
      throw createApiError(
        `Expected JSON response but received ${contentType || "unknown content type"} ` +
          `(${response.status} ${response.statusText})`,
        response.status,
        undefined,
        text,
      );
    }
    const body = await readJsonResponse(response);
    // ParseError responses use a detail envelope instead of validation results.
    // Keep malformed validation results reportable, even when their status is 400.
    if (
      response.status === 400 &&
      body &&
      typeof body === "object" &&
      !("valid" in body) &&
      "detail" in body &&
      typeof body.detail === "string"
    ) {
      throw createApiError(body.detail, 400, body.detail, body);
    }
    return EventsValidationResponseSchema.parse(body);
  }

  /**
   * List the organization's visible environments, optionally scoped to a
   * project. The endpoint (`GET /organizations/{org}/environments/`) already
   * filters to visible environments and excludes the empty-name "No Environment"
   * pseudo-env; passing `project` narrows the list (verified against
   * getsentry/sentry `OrganizationEnvironmentsEndpoint`).
   */
  async listEnvironments(
    {
      organizationSlug,
      projectId,
    }: {
      organizationSlug: string;
      projectId?: string | undefined;
    },
    opts?: RequestOptions,
  ): Promise<OrganizationEnvironmentList> {
    const queryParams = new URLSearchParams();
    if (projectId) {
      queryParams.set("project", projectId);
    }
    const suffix = queryParams.toString();
    const body = await this.requestJSON(
      // oxlint-disable-next-line toolkit/use-generated-operation -- listOrganizationEnvironments lacks the project param that Sentry reads
      apiPath`/organizations/${organizationSlug}/environments/` +
        (suffix ? `?${suffix}` : ""),
      undefined,
      opts,
    );
    return OrganizationEnvironmentListSchema.parse(body);
  }

  private async fetchTraceItemAttributes(
    organizationSlug: string,
    itemType: TraceItemType,
    project?: string,
    statsPeriod?: string,
    start?: string,
    end?: string,
    substringMatch?: string,
    query?: string,
    context?: boolean,
    opts?: RequestOptions,
  ): Promise<TraceItemAttribute[]> {
    const { data } = await listOrganizationTraceItemAttributes({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/trace-items/attributes/`,
        opts?.host,
      ),
      path: { organization_id_or_slug: organizationSlug },
      query: omitUndefined({
        itemType,
        project: project ? [project] : undefined,
        substringMatch: substringMatch || undefined,
        query: query || undefined,
        expand: context ? ["context" as const] : undefined,
        ...timeQuery(statsPeriod, start, end),
      }),
      throwOnError: true,
    });
    return TraceItemAttributeListSchema.parse(data);
  }

  /**
   * Lists issues within an organization or project.
   *
   * Issues represent groups of similar errors or problems in your application.
   * Supports Sentry's powerful query syntax for filtering and sorting.
   *
   * @param params Query parameters
   * @param params.organizationSlug Organization identifier
   * @param params.projectSlug Project identifier (optional, scopes to specific project)
   * @param params.query Sentry search query (e.g., "is:unresolved browser:chrome")
   * @param params.sortBy Sort order ("user", "freq", "date", "new", "recommended")
   * @param opts Request options
   * @returns Array of issues with metadata and statistics
   *
   * @example
   * ```typescript
   * // Recent unresolved issues
   * const issues = await apiService.listIssues({
   *   organizationSlug: "my-org",
   *   query: "is:unresolved",
   *   sortBy: "date"
   * });
   *
   * // High-frequency errors in specific project
   * const critical = await apiService.listIssues({
   *   organizationSlug: "my-org",
   *   projectId: "123456",
   *   query: "level:error",
   *   sortBy: "freq"
   * });
   * ```
   */
  async listIssues(
    {
      organizationSlug,
      projectId,
      query,
      sortBy,
      limit = 10,
      statsPeriod = DEFAULT_SEARCH_ISSUES_PERIOD,
      filteredCounts = false,
    }: {
      organizationSlug: string;
      projectId?: string | undefined;
      query?: string | null;
      sortBy?: "user" | "freq" | "date" | "new" | "recommended";
      limit?: number;
      /**
       * Also return each issue's `filtered` counts: events that match the
       * query's event filters, such as `environment:`. Sentry runs the extra
       * Snuba query only when the query has event filters.
       */
      filteredCounts?: boolean;
      /**
       * Controls the search time window - which issues are included in results.
       * Note: this is NOT the sparkline/stats period (that would be groupStatsPeriod).
       * The Sentry API accepts any Nh/Nd/Nw format and defaults to 90d when omitted,
       * but large windows risk timeouts on busy orgs.
       */
      statsPeriod?: string;
    },
    opts?: RequestOptions,
  ): Promise<IssueList> {
    const { data } = await listOrganizationIssues({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/issues/`,
        opts?.host,
      ),
      path: { organization_id_or_slug: organizationSlug },
      query: omitUndefined({
        limit,
        sort: sortBy,
        statsPeriod,
        // Always send `query`, even empty: Sentry applies `is:unresolved`
        // only when the parameter is missing.
        query: query ?? "",
        project: projectId ? [projectId] : undefined,
        // Skip the Snuba queries behind fields the caller doesn't read: the
        // unhandled flag, the `lifetime` counts, and the `filtered` counts
        // unless asked for. The top-level count, userCount, firstSeen, and
        // lastSeen stay. Don't collapse `stats`: that drops those top-level
        // fields too.
        collapse: [
          "unhandled" as const,
          "lifetime" as const,
          ...(filteredCounts ? [] : ["filtered" as const]),
        ],
      }),
      throwOnError: true,
    });
    return IssueListSchema.parse(data);
  }

  async getIssue(
    {
      organizationSlug,
      issueId,
    }: {
      organizationSlug: string;
      issueId: string;
    },
    opts?: RequestOptions,
  ): Promise<Issue> {
    const { data } = await getOrganizationIssue({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/issues/${issueId}/`,
        opts?.host,
      ),
      path: { organization_id_or_slug: organizationSlug, issue_id: issueId },
      throwOnError: true,
    });
    return IssueSchema.parse(data);
  }

  /**
   * Lists other issues related to an issue, each with the relation types that
   * matched it, plus whether each requested type ran, didn't apply, or
   * failed. Sentry returns 503 only when every requested type failed.
   *
   * @param params.types Relation types to return; every known type when empty
   *   or omitted
   * @param params.limit Maximum issues per relation type (Sentry allows 1-100)
   * @param params.eventId One of the issue's events to find relations from,
   *   such as its trace; the issue's latest event when omitted. Sentry returns
   *   404 when the event isn't in the issue.
   * @see https://github.com/getsentry/sentry/blob/master/src/sentry/issues/endpoints/group_related.py
   */
  async getRelatedIssues(
    {
      organizationSlug,
      issueId,
      types,
      limit,
      eventId,
    }: {
      organizationSlug: string;
      issueId: string;
      types?: readonly RelatedIssueType[] | undefined;
      limit?: number | undefined;
      eventId?: string | undefined;
    },
    opts?: RequestOptions,
  ): Promise<RelatedIssues> {
    const { data } = await listOrganizationIssueRelatedIssues({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/issues/${issueId}/related/`,
        opts?.host,
      ),
      path: { organization_id_or_slug: organizationSlug, issue_id: issueId },
      query: {
        // Always name the types: left to its default, Sentry returns every type
        // it has, and one added later would fail the response schema's enum.
        type: [...(types?.length ? types : RELATED_ISSUE_TYPES)],
        ...(limit !== undefined && { limit }),
        ...(eventId !== undefined && { eventId }),
      },
      throwOnError: true,
    });
    return RelatedIssuesResponseSchema.parse(data);
  }

  /**
   * Retrieves tag value distribution for a specific issue.
   *
   * Returns aggregate counts of unique tag values, useful for understanding
   * how an issue is distributed across different tag values (e.g., URLs,
   * browsers, environments).
   *
   * @param params Query parameters
   * @param params.organizationSlug Organization identifier
   * @param params.issueId Issue identifier (short ID or numeric ID)
   * @param params.tagKey Tag key to get values for (e.g., "url", "browser", "environment")
   * @param opts Request options
   * @returns Tag value distribution with counts and percentages
   *
   * @example
   * ```typescript
   * const tagValues = await apiService.getIssueTagValues({
   *   organizationSlug: "my-org",
   *   issueId: "PROJECT-123",
   *   tagKey: "url"
   * });
   * console.log(`Total unique values: ${tagValues.totalValues}`);
   * tagValues.topValues.forEach(v => console.log(`${v.value}: ${v.count}`));
   * ```
   */
  async getIssueTagValues(
    {
      organizationSlug,
      issueId,
      tagKey,
    }: {
      organizationSlug: string;
      issueId: string;
      tagKey: string;
    },
    opts?: RequestOptions,
  ): Promise<IssueTagValues> {
    const { data } = await getOrganizationIssueTag({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/issues/${issueId}/tags/${tagKey}/`,
        opts?.host,
      ),
      path: {
        organization_id_or_slug: organizationSlug,
        issue_id: issueId,
        key: tagKey,
      },
      throwOnError: true,
    });
    return IssueTagValuesSchema.parse(data);
  }

  /** The collection GET is private, so @sentry/api only generates the detail read. */
  async listInvestigations(
    {
      organizationSlug,
      query,
      trigger,
      archived,
      limit,
      cursor,
    }: {
      organizationSlug: string;
      query?: string | undefined;
      trigger?: InvestigationTriggerFilter | undefined;
      archived?: boolean;
      limit: number;
      cursor?: string | undefined;
    },
    opts?: RequestOptions,
  ) {
    const search = new URLSearchParams({ per_page: String(limit) });
    if (query) search.set("query", query);
    if (trigger) search.set("trigger", trigger);
    if (archived) search.set("status", "archived");
    if (cursor) search.set("cursor", cursor);

    const response = await this.request(
      `${apiPath`/organizations/${organizationSlug}/notebooks/`}?${search}`,
      undefined,
      opts,
    );
    return {
      investigations: InvestigationListSchema.parse(
        await readJsonResponse(response),
      ),
      nextCursor: nextPageCursor(response),
    };
  }

  async getInvestigation(
    {
      organizationSlug,
      investigationId,
    }: { organizationSlug: string; investigationId: string },
    opts?: RequestOptions,
  ) {
    try {
      const { data } = await getOrganizationNotebook({
        client: this.sdkClient(
          apiPath`/organizations/${organizationSlug}/notebooks/${investigationId}/`,
          opts?.host,
        ),
        path: {
          organization_id_or_slug: organizationSlug,
          notebook_id: investigationId,
        },
        throwOnError: true,
      });
      return InvestigationSchema.parse(data);
    } catch (error) {
      // Sentry also returns 404 when investigations are unavailable to the caller.
      if (error instanceof ApiNotFoundError) {
        throw new ApiNotFoundError(
          "Investigation not found. Check the organization, investigation ID, and access to Seer investigations.",
          error.detail,
          error.responseBody,
        );
      }
      throw error;
    }
  }

  /**
   * Lists the tag keys recorded on an issue's events, with the number of
   * events that carry each key.
   *
   * `@sentry/api` has no operation for this private endpoint. `limit` caps the
   * top values Sentry returns per key; one is enough here because callers
   * only need the keys.
   *
   * @param params.organizationSlug Organization identifier
   * @param params.issueId Issue identifier (short ID or numeric ID)
   * @param opts Request options
   * @returns The issue's tag keys. Throws ApiNotFoundError when the issue does not exist.
   */
  async listIssueTags(
    {
      organizationSlug,
      issueId,
    }: {
      organizationSlug: string;
      issueId: string;
    },
    opts?: RequestOptions,
  ): Promise<IssueTagKeyList> {
    const body = await this.requestJSON(
      apiPath`/organizations/${organizationSlug}/issues/${issueId}/tags/` +
        "?limit=1",
      undefined,
      opts,
    );
    return IssueTagKeyListSchema.parse(body);
  }

  /**
   * Retrieves Sentry App issue associations. Native links come from listIssueIntegrations.
   *
   * @param params Query parameters
   * @param params.organizationSlug Organization identifier
   * @param params.issueId Issue identifier (short ID or numeric ID)
   * @param opts Request options
   * @returns Array of external issue links with service type and URL
   */
  async getIssueExternalLinks(
    {
      organizationSlug,
      issueId,
    }: {
      organizationSlug: string;
      issueId: string;
    },
    opts?: RequestOptions,
  ): Promise<ExternalIssueList> {
    const client = this.sdkClient(
      apiPath`/organizations/${organizationSlug}/issues/${issueId}/external-issues/`,
      opts?.host,
    );
    // The endpoint has no per_page parameter; Sentry's default page is 100.
    return await this.collectAllPages(
      (cursor) =>
        listOrganizationIssueExternalIssues({
          client,
          path: {
            organization_id_or_slug: organizationSlug,
            issue_id: issueId,
          },
          query: omitUndefined({ cursor }),
          throwOnError: true,
        }),
      ExternalIssueListSchema,
      "listing issue external links",
    );
  }

  /** Walks every page of a Link-paginated list, or throws. */
  private async collectAllPages<T>(
    fetchPage: (
      cursor: string | undefined,
    ) => Promise<{ data: unknown; response: Response }>,
    schema: z.ZodType<T[]>,
    context: string,
  ): Promise<T[]> {
    return await fetchEveryPage(async (cursor) => {
      const { data, response } = await fetchPage(cursor);
      return { data: schema.parse(data), nextCursor: nextPageCursor(response) };
    }, context);
  }

  async listIssueIntegrations(
    {
      organizationSlug,
      issueId,
    }: { organizationSlug: string; issueId: string },
    opts?: RequestOptions,
  ): Promise<IssueIntegrationList> {
    const client = this.sdkClient(
      apiPath`/organizations/${organizationSlug}/issues/${issueId}/integrations/`,
      opts?.host,
    );
    return await this.collectAllPages(
      (cursor) =>
        listOrganizationIssueIntegrations({
          client,
          path: {
            organization_id_or_slug: organizationSlug,
            issue_id: issueId,
          },
          query: omitUndefined({ per_page: 100, cursor }),
          throwOnError: true,
        }),
      IssueIntegrationListSchema,
      "listing issue integrations",
    );
  }

  /** Send a complete provider URL; HTTP 201 distinguishes a new association from a retry. */
  async linkNativeExternalIssue(
    {
      organizationSlug,
      issueId,
      integrationId,
      externalIssueUrl,
    }: {
      organizationSlug: string;
      issueId: string;
      integrationId: string;
      externalIssueUrl: string;
    },
    opts?: RequestOptions,
  ): Promise<{ issue: NativeExternalIssue; changed: boolean }> {
    const response = await this.request(
      apiPath`/organizations/${organizationSlug}/issues/${issueId}/integrations/${integrationId}/`,
      {
        method: "PUT",
        body: JSON.stringify({ externalIssue: externalIssueUrl }),
      },
      opts,
    );
    return {
      issue: NativeExternalIssueSchema.parse(await readJsonResponse(response)),
      changed: response.status === 201,
    };
  }

  /** Delete using Sentry's ExternalIssue ID, not the provider's issue number. */
  async unlinkNativeExternalIssue(
    {
      organizationSlug,
      issueId,
      integrationId,
      externalIssueId,
    }: {
      organizationSlug: string;
      issueId: string;
      integrationId: string;
      externalIssueId: string;
    },
    opts?: RequestOptions,
  ): Promise<void> {
    const query = new URLSearchParams({ externalIssue: externalIssueId });
    await this.request(
      apiPath`/organizations/${organizationSlug}/issues/${issueId}/integrations/${integrationId}/` +
        `?${query.toString()}`,
      { method: "DELETE" },
      opts,
    );
  }

  async listSentryAppInstallations(
    { organizationSlug }: { organizationSlug: string },
    opts?: RequestOptions,
  ): Promise<SentryAppInstallationList> {
    const client = this.sdkClient(
      apiPath`/organizations/${organizationSlug}/sentry-app-installations/`,
      this.controlHost(opts),
    );
    // The endpoint has no per_page parameter; Sentry's default page is 100.
    return await this.collectAllPages(
      (cursor) =>
        listOrganizationSentryAppInstallations({
          client,
          path: { organization_id_or_slug: organizationSlug },
          query: omitUndefined({ cursor }),
          throwOnError: true,
        }),
      SentryAppInstallationListSchema,
      "listing Sentry App installations",
    );
  }

  async listSentryAppComponents(
    { organizationSlug }: { organizationSlug: string },
    opts?: RequestOptions,
  ): Promise<SentryAppComponentList> {
    const client = this.sdkClient(
      apiPath`/organizations/${organizationSlug}/sentry-app-components/`,
      this.controlHost(opts),
    );
    // The endpoint has no per_page parameter; Sentry's default page is 100.
    return await this.collectAllPages(
      (cursor) =>
        listOrganizationSentryAppComponents({
          client,
          path: { organization_id_or_slug: organizationSlug },
          query: omitUndefined({ filter: "issue-link", cursor }),
          throwOnError: true,
        }),
      SentryAppComponentListSchema,
      "listing Sentry App issue-link components",
    );
  }

  async getSentryAppExternalRequestOptions(
    {
      installationUuid,
      uri,
      query,
      projectId,
      dependentData,
    }: {
      installationUuid: string;
      uri: string;
      query?: string | undefined;
      projectId?: string | undefined;
      dependentData?: Record<string, string | number> | undefined;
    },
    opts?: RequestOptions,
  ): Promise<SentryAppExternalRequestOptions> {
    const { data } = await getSentryAppInstallationExternalRequestOptions({
      client: this.sdkClient(
        apiPath`/sentry-app-installations/${installationUuid}/external-requests/`,
        this.controlHost(opts),
      ),
      path: { uuid: installationUuid },
      query: omitUndefined({
        uri,
        query,
        projectId: projectId === undefined ? undefined : Number(projectId),
        dependentData:
          dependentData === undefined
            ? undefined
            : JSON.stringify(dependentData),
      }),
      throwOnError: true,
    });
    return SentryAppExternalRequestOptionsSchema.parse(data);
  }

  /** Invoke the App callback with an exact canonical-URL guard, preserving HTTP 200/201. */
  async linkSentryAppExternalIssue(
    {
      installationUuid,
      issueId,
      uri,
      fields,
      expectedExternalIssueUrl,
    }: {
      installationUuid: string;
      issueId: string;
      uri: string;
      fields: Record<string, string | number>;
      expectedExternalIssueUrl: string;
    },
    opts?: RequestOptions,
  ): Promise<{ issue: ExternalIssue; changed: boolean }> {
    const query = new URLSearchParams({ expectedExternalIssueUrl });
    const response = await this.request(
      apiPath`/sentry-app-installations/${installationUuid}/external-issue-actions/` +
        `?${query.toString()}`,
      {
        method: "POST",
        body: JSON.stringify({
          ...fields,
          groupId: issueId,
          action: "link",
          uri,
        }),
      },
      { ...opts, host: this.controlHost(opts) },
    );
    return {
      issue: ExternalIssueSchema.parse(await readJsonResponse(response)),
      changed: response.status === 201,
    };
  }

  /** Delete a group-scoped App association with event:write permissions. */
  async unlinkSentryAppExternalIssue(
    {
      organizationSlug,
      issueId,
      externalIssueId,
    }: {
      organizationSlug: string;
      issueId: string;
      externalIssueId: string;
    },
    opts?: RequestOptions,
  ): Promise<void> {
    await this.request(
      apiPath`/organizations/${organizationSlug}/issues/${issueId}/external-issues/${externalIssueId}/`,
      { method: "DELETE" },
      opts,
    );
  }

  /**
   * Retrieves issue user reports and returns the next Sentry cursor when another page exists.
   */
  async getIssueUserReports(
    {
      organizationSlug,
      issueId,
      cursor,
      limit,
    }: {
      organizationSlug: string;
      issueId: string;
      cursor?: string | null;
      limit?: number;
    },
    opts?: RequestOptions,
  ): Promise<{ reports: UserReportList; nextCursor: string | null }> {
    const searchQuery = new URLSearchParams();
    if (cursor) {
      searchQuery.set("cursor", cursor);
    }
    if (limit !== undefined) {
      searchQuery.set("per_page", String(limit));
    }

    const path = apiPath`/organizations/${organizationSlug}/issues/${issueId}/user-reports/`;
    const response = await this.request(
      searchQuery.toString() ? `${path}?${searchQuery.toString()}` : path,
      undefined,
      opts,
    );
    const body = await readJsonResponse(response);
    return {
      reports: UserReportListSchema.parse(body),
      nextCursor: nextPageCursor(response),
    };
  }

  async getEventForIssue(
    {
      organizationSlug,
      issueId,
      eventId,
    }: {
      organizationSlug: string;
      issueId: string;
      eventId: string;
    },
    opts?: RequestOptions,
  ): Promise<Event> {
    // @sentry/api sends `collapse=adjacentEvents` by default, so Sentry skips
    // the next/previous-event lookups; no tool reads `nextEventID` or
    // `previousEventID`.
    const { data: body }: { data: unknown } = await getOrganizationIssueEvent({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/issues/${issueId}/events/${eventId}/`,
        opts?.host,
      ),
      path: {
        organization_id_or_slug: organizationSlug,
        issue_id: issueId,
        event_id: eventId,
      },
      throwOnError: true,
    });

    // Try to parse with known event schemas first
    const parseResult = EventSchema.safeParse(body);

    if (parseResult.success) {
      const rawEvent = parseResult.data;

      // Return known event types with proper type discrimination
      // "default" type represents error events without exception data
      if (rawEvent.type === "error" || rawEvent.type === "default") {
        return rawEvent;
      }
      if (rawEvent.type === "transaction") {
        return rawEvent;
      }
      // "generic" type represents performance regression events and other metric-based issues
      if (rawEvent.type === "generic") {
        return rawEvent;
      }
      // "csp" type represents Content Security Policy violations
      if (rawEvent.type === "csp") {
        return rawEvent;
      }

      // Unknown event type that passed schema validation
      // This means Sentry added a new event type we don't support yet
      const eventType =
        typeof rawEvent.type === "string"
          ? rawEvent.type
          : String(rawEvent.type);

      // Log to Sentry so we can track new event types and add support
      logIssue(`Unsupported event type: ${eventType}`, {
        extra: {
          eventType,
          eventId: rawEvent.id,
        },
      });

      return rawEvent; // Return as UnknownEvent
    }

    // Schema validation failed - this is a serious problem
    // The API response doesn't match our expected structure at all
    const bodyObj = body as Record<string, unknown>;
    const eventType =
      typeof bodyObj["type"] === "string"
        ? bodyObj["type"]
        : String(bodyObj["type"]);

    logIssue(`Event failed schema validation: ${eventType}`, {
      extra: {
        eventType,
        eventId: bodyObj["id"],
        validationError: parseResult.error.message,
        validationIssues: parseResult.error.issues,
        // Log the container type, not user-provided extra data.
        contextType:
          bodyObj["context"] === null
            ? "null"
            : Array.isArray(bodyObj["context"])
              ? "array"
              : typeof bodyObj["context"],
      },
    });

    // Throw error - schema failures mean broken API contract
    throw new ApiValidationError(
      `Event failed schema validation: ${parseResult.error.message}`,
      undefined,
      undefined,
      body,
    );
  }

  async getLatestEventForIssue(
    {
      organizationSlug,
      issueId,
    }: {
      organizationSlug: string;
      issueId: string;
    },
    opts?: RequestOptions,
  ): Promise<Event> {
    return await this.getEventForIssue(
      {
        organizationSlug,
        issueId,
        eventId: "latest",
      },
      opts,
    );
  }

  /**
   * Resolves a stack frame through the project's configured source code mapping.
   * The upstream endpoint verifies the mapped path with the SCM integration.
   */
  async getStacktraceLink(
    {
      organizationSlug,
      projectSlug,
      file,
      platform,
      lineNo,
      absPath,
      module,
      package: framePackage,
      commitId,
      groupId,
      sdkName,
      signal,
    }: {
      organizationSlug: string;
      projectSlug: string;
      file: string;
      platform?: string | undefined;
      lineNo?: number;
      absPath?: string | undefined;
      module?: string | undefined;
      package?: string | undefined;
      commitId?: string | undefined;
      groupId?: string | undefined;
      sdkName?: string | undefined;
      signal?: AbortSignal;
    },
    opts?: RequestOptions,
  ): Promise<StacktraceLink> {
    const { data } = await getProjectStacktraceLink({
      client: this.sdkClient(
        apiPath`/projects/${organizationSlug}/${projectSlug}/stacktrace-link/`,
        opts?.host,
      ),
      path: {
        organization_id_or_slug: organizationSlug,
        project_id_or_slug: projectSlug,
      },
      query: omitUndefined({
        file,
        platform: platform || undefined,
        lineNo: lineNo === undefined ? undefined : String(lineNo),
        absPath: absPath || undefined,
        module: module || undefined,
        package: framePackage || undefined,
        commitId: commitId || undefined,
        groupId: groupId || undefined,
        sdkName: sdkName || undefined,
      }),
      ...this.sdkSignal(signal),
      throwOnError: true,
    });
    return StacktraceLinkSchema.parse(data);
  }

  /**
   * Checks frame by frame why Sentry could or could not apply JavaScript source
   * maps to an event: debug IDs, release artifacts, and fetched sources.
   *
   * @see https://github.com/getsentry/sentry/blob/master/src/sentry/api/endpoints/source_map_debug.py
   */
  async getSourceMapDebug(
    {
      organizationSlug,
      projectSlug,
      eventId,
      signal,
    }: {
      organizationSlug: string;
      projectSlug: string;
      eventId: string;
      signal?: AbortSignal;
    },
    opts?: RequestOptions,
  ): Promise<SourceMapDebug> {
    const { data } = await getProjectEventSourceMapDebug({
      client: this.sdkClient(
        apiPath`/projects/${organizationSlug}/${projectSlug}/events/${eventId}/source-map-debug/`,
        opts?.host,
      ),
      path: {
        organization_id_or_slug: organizationSlug,
        project_id_or_slug: projectSlug,
        event_id: eventId,
      },
      ...this.sdkSignal(signal),
      throwOnError: true,
    });
    return SourceMapDebugSchema.parse(data);
  }

  /**
   * Lists events for a specific issue.
   * Uses the issue-specific endpoint which already filters by issue ID.
   *
   * @see https://docs.sentry.io/api/events/list-an-issues-events/
   */
  async listEventsForIssue(
    {
      organizationSlug,
      issueId,
      query,
      limit = 50,
      statsPeriod,
      start,
      end,
      full = false,
    }: {
      organizationSlug: string;
      issueId: string;
      query?: string;
      limit?: number;
      statsPeriod?: string;
      start?: string;
      end?: string;
      full?: boolean;
    },
    opts?: RequestOptions,
  ): Promise<unknown> {
    // Sentry always returns these newest first; the endpoint has no sort.
    const { data } = await listOrganizationIssueEvents({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/issues/${issueId}/events/`,
        opts?.host,
      ),
      path: { organization_id_or_slug: organizationSlug, issue_id: issueId },
      query: omitUndefined({
        query: query || undefined,
        per_page: limit,
        ...(statsPeriod ? { statsPeriod } : start && end ? { start, end } : {}),
        full: full || undefined,
      }),
      throwOnError: true,
    });
    return data;
  }

  async listEventAttachments(
    {
      organizationSlug,
      projectSlug,
      eventId,
    }: {
      organizationSlug: string;
      projectSlug: string;
      eventId: string;
    },
    opts?: RequestOptions,
  ): Promise<EventAttachmentList> {
    const { data } = await listProjectEventAttachments({
      client: this.sdkClient(
        apiPath`/projects/${organizationSlug}/${projectSlug}/events/${eventId}/attachments/`,
        opts?.host,
      ),
      path: {
        organization_id_or_slug: organizationSlug,
        project_id_or_slug: projectSlug,
        event_id: eventId,
      },
      throwOnError: true,
    });
    return EventAttachmentListSchema.parse(data);
  }

  async getEventAttachment(
    {
      organizationSlug,
      projectSlug,
      eventId,
      attachmentId,
      maxInlineBytes = DEFAULT_MAX_INLINE_ATTACHMENT_BYTES,
    }: {
      organizationSlug: string;
      projectSlug: string;
      eventId: string;
      attachmentId: string;
      /**
       * Attachments larger than this (by metadata `size`) skip download —
       * `getEventAttachment` returns `bytes: null`. Defaults to
       * {@link DEFAULT_MAX_INLINE_ATTACHMENT_BYTES}.
       */
      maxInlineBytes?: number;
    },
    opts?: RequestOptions,
  ): Promise<{
    attachment: EventAttachment;
    /** Authenticated API download URL (requires credentials). */
    downloadUrl: string;
    /**
     * Presigned URL that downloads the file directly without credentials, or
     * `null` when unavailable. Only set on the skipped-download path.
     */
    directDownloadUrl: string | null;
    filename: string;
    /** Raw file bytes, or `null` when the download was skipped. */
    bytes: Uint8Array | null;
    contentType: string;
  }> {
    // Get the attachment metadata first
    const attachments = await this.listEventAttachments(
      { organizationSlug, projectSlug, eventId },
      opts,
    );
    const attachment = attachments.find((att) => att.id === attachmentId);

    if (!attachment) {
      throw new ApiNotFoundError(
        `Attachment with ID ${attachmentId} not found for event ${eventId}`,
      );
    }

    const downloadPath =
      // oxlint-disable-next-line toolkit/use-generated-operation -- downloads raw bytes and reads the redirect URL; sdkClient only parses JSON
      apiPath`/projects/${organizationSlug}/${projectSlug}/events/${eventId}/attachments/${attachmentId}/` +
      `?download=1`;

    // Skip the download for oversized attachments — buffering and base64
    // encoding them can exhaust the worker's memory. Decide from the metadata
    // size so we never issue the request.
    if (attachment.size > maxInlineBytes) {
      const directDownloadUrl = await this.resolveDirectDownloadUrl(
        downloadPath,
        opts,
      );
      return {
        attachment,
        downloadUrl: `${this.apiPrefix}${downloadPath}`,
        directDownloadUrl,
        filename: attachment.name,
        bytes: null,
        contentType: attachment.mimetype || "application/octet-stream",
      };
    }

    // Download the actual file content
    const downloadResponse = await this.request(
      downloadPath,
      { method: "GET" },
      { ...opts, stream: true },
    );

    // Prefer Content-Type from the download response over the metadata mimetype:
    // the two share the same DB source but the download header reflects any
    // server-side correction (getsentry/sentry#115977) applied at request time.
    const contentType =
      downloadResponse.headers.get("content-type")?.split(";")[0]?.trim() ||
      attachment.mimetype ||
      "application/octet-stream";

    // Read the body once as bytes; arrayBuffer() avoids the extra copy that
    // blob() + blob.arrayBuffer() would hold at the same time.
    const bytes = new Uint8Array(await downloadResponse.arrayBuffer());

    return {
      attachment,
      downloadUrl: downloadResponse.url,
      directDownloadUrl: null,
      filename: attachment.name,
      bytes,
      contentType,
    };
  }

  /**
   * Probe the download endpoint for a presigned URL without buffering the file.
   *
   * Objectstore attachments redirect to a presigned URL (returned here); legacy
   * ones stream a 200 with no redirect, so there is no direct URL. The body is
   * discarded either way — we only need the URL.
   */
  private async resolveDirectDownloadUrl(
    downloadPath: string,
    opts?: RequestOptions,
  ): Promise<string | null> {
    try {
      const response = await this.request(
        downloadPath,
        { method: "GET" },
        { ...opts, stream: true },
      );
      const directUrl = response.redirected ? response.url : null;
      // Don't await cancel(): we already have the URL, and awaiting it can
      // stall on some runtimes.
      void response.body?.cancel().catch(() => {});
      return directUrl;
    } catch {
      return null;
    }
  }

  async getReplayDetails(
    params: {
      organizationSlug: string;
      replayId: string;
    },
    opts?: RequestOptions,
  ): Promise<ReplayDetails> {
    const response = await getReplay(
      this.target(opts?.host),
      params,
      z.object({ data: ReplayDetailsSchema }),
    );
    return response.data;
  }

  async listReplayIdsForIssue(
    params: {
      organizationSlug: string;
      issueId: string | number;
      dataSource: "errors" | "search_issues";
    },
    opts?: RequestOptions,
  ): Promise<string[]> {
    const replayIdsByResource = await listIssueReplayIds(
      this.target(opts?.host),
      params,
      ReplayIdsByResourceSchema,
    );
    return replayIdsByResource[String(params.issueId)] ?? [];
  }

  /**
   * Visits a replay's recording segments page by page.
   *
   * Sentry paginates this endpoint at most 100 segments per page and reports
   * continuation through the `Link` header, so long replays need the cursor.
   * Segments are handed to `onSegment` as each page arrives instead of being
   * collected, because full DOM snapshots make raw pages large and callers
   * only keep a small projection of each one.
   */
  async visitReplayRecordingSegments(
    params: {
      organizationSlug: string;
      projectSlugOrId: string;
      replayId: string;
      maxSegments: number;
    },
    onSegment: (events: unknown[]) => void,
    opts?: RequestOptions,
  ): Promise<{ segmentsRead: number; truncated: boolean }> {
    return await visitReplayRecordingSegments(
      this.target(opts?.host),
      params,
      ReplayRecordingSegmentPageSchema,
      onSegment,
    );
  }

  async updateIssue(
    {
      organizationSlug,
      issueId,
      status,
      assignedTo,
      substatus,
      ignoreDuration,
      ignoreCount,
      ignoreWindow,
      ignoreUserCount,
      ignoreUserWindow,
      statusDetails,
      priority,
    }: {
      organizationSlug: string;
      issueId: string;
      status?: string | undefined;
      assignedTo?: string | null | undefined;
      priority?: string | undefined;
      substatus?: string | undefined;
      ignoreDuration?: number | undefined;
      ignoreCount?: number | undefined;
      ignoreWindow?: number | undefined;
      ignoreUserCount?: number | undefined;
      ignoreUserWindow?: number | undefined;
      statusDetails?: IssueResolutionDetails | undefined;
    },
    opts?: RequestOptions,
  ): Promise<Issue> {
    const updateData: {
      status?: string;
      assignedTo?: string;
      substatus?: string;
      ignoreDuration?: number;
      ignoreCount?: number;
      ignoreWindow?: number;
      ignoreUserCount?: number;
      ignoreUserWindow?: number;
      statusDetails?: IssueResolutionDetails;
      priority?: string;
    } = {};
    if (status !== undefined) updateData.status = status;
    if (priority !== undefined) updateData.priority = priority;
    if (statusDetails !== undefined) updateData.statusDetails = statusDetails;
    if (assignedTo !== undefined) updateData.assignedTo = assignedTo ?? "";
    if (substatus !== undefined) updateData.substatus = substatus;
    if (ignoreDuration !== undefined)
      updateData.ignoreDuration = ignoreDuration;
    if (ignoreCount !== undefined) updateData.ignoreCount = ignoreCount;
    if (ignoreWindow !== undefined) updateData.ignoreWindow = ignoreWindow;
    if (ignoreUserCount !== undefined) {
      updateData.ignoreUserCount = ignoreUserCount;
    }
    if (ignoreUserWindow !== undefined) {
      updateData.ignoreUserWindow = ignoreUserWindow;
    }

    const body = await this.requestJSON(
      apiPath`/organizations/${organizationSlug}/issues/${issueId}/`,
      {
        method: "PUT",
        body: JSON.stringify(updateData),
      },
      opts,
    );
    return IssueSchema.parse(body);
  }

  async createIssueComment(
    {
      organizationSlug,
      issueId,
      text,
    }: {
      organizationSlug: string;
      issueId: string;
      text: string;
    },
    opts?: RequestOptions,
  ): Promise<IssueComment> {
    const body = await this.requestJSON(
      apiPath`/organizations/${organizationSlug}/issues/${issueId}/notes/`,
      {
        method: "POST",
        body: JSON.stringify({ text }),
      },
      opts,
    );
    return IssueCommentSchema.parse(body);
  }

  /**
   * Lists a page of the authenticated user's inbox items, most recent
   * activity first. Sentry answers 404 when the organization lacks the
   * `organizations:universal-inbox` feature, and 403 `user-required` for a
   * token with no user behind it, such as an org auth token.
   */
  async listInboxItems(
    {
      organizationSlug,
      filters = {},
      limit = 25,
      cursor,
    }: {
      organizationSlug: string;
      filters?: InboxFilters;
      limit?: number;
      cursor?: string | undefined;
    },
    opts?: RequestOptions,
  ): Promise<{ items: InboxItemList; nextCursor: string | null }> {
    const { data, response } = await listOrganizationInbox({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/inbox/`,
        opts?.host,
      ),
      path: { organization_id_or_slug: organizationSlug },
      query: omitUndefined({ ...inboxQuery(filters), per_page: limit, cursor }),
      throwOnError: true,
    });
    return {
      items: InboxItemListSchema.parse(data),
      nextCursor: nextPageCursor(response),
    };
  }

  /** Counts the authenticated user's inbox items that match the filters. */
  async countInboxItems(
    {
      organizationSlug,
      filters = {},
    }: {
      organizationSlug: string;
      filters?: InboxFilters;
    },
    opts?: RequestOptions,
  ): Promise<number> {
    const { data } = await listOrganizationInboxCount({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/inbox/count/`,
        opts?.host,
      ),
      path: { organization_id_or_slug: organizationSlug },
      query: inboxQuery(filters),
      throwOnError: true,
    });
    return InboxCountSchema.parse(data).count;
  }

  async getIssueActivity(
    {
      organizationSlug,
      issueId,
    }: {
      organizationSlug: string;
      issueId: string;
    },
    opts?: RequestOptions,
  ): Promise<IssueActivityList> {
    const { data } = await listOrganizationIssueActivities({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/issues/${issueId}/activities/`,
        opts?.host,
      ),
      path: { organization_id_or_slug: organizationSlug, issue_id: issueId },
      throwOnError: true,
    });
    return IssueActivityListResponseSchema.parse(data).activity;
  }

  async listIssueComments(
    {
      organizationSlug,
      issueId,
      limit,
    }: {
      organizationSlug: string;
      issueId: string;
      limit?: number;
    },
    opts?: RequestOptions,
  ): Promise<IssueCommentList> {
    const searchQuery = new URLSearchParams();
    if (limit !== undefined) {
      searchQuery.set("per_page", String(limit));
    }

    // oxlint-disable-next-line toolkit/use-generated-operation -- listOrganizationIssueNotes lacks per_page, so the tool's limit would be dropped
    const path = apiPath`/organizations/${organizationSlug}/issues/${issueId}/notes/`;
    const body = await this.requestJSON(
      searchQuery.toString() ? `${path}?${searchQuery.toString()}` : path,
      undefined,
      opts,
    );
    return IssueCommentListSchema.parse(body);
  }

  // ================================================================================
  // API QUERY BUILDERS FOR DIFFERENT SENTRY APIS
  // ================================================================================

  /**
   * Builds query parameters for the legacy Discover API (primarily used by errors dataset).
   *
   * Note: While the API endpoint is the same for all datasets, we maintain separate
   * builders to make future divergence easier and to keep the code organized.
   */
  private buildDiscoverApiQuery(params: {
    query: string;
    fields: string[];
    limit: number;
    projectId?: string | undefined;
    dataset?: "errors" | "tracemetrics" | "profiles";
    statsPeriod?: string | undefined;
    start?: string | undefined;
    end?: string | undefined;
    sort: string;
  }): URLSearchParams {
    const queryParams = new URLSearchParams();

    // Basic parameters
    queryParams.set("per_page", params.limit.toString());
    queryParams.set("query", params.query);
    queryParams.set("dataset", params.dataset ?? "errors");

    applyTimeParams(queryParams, params.statsPeriod, params.start, params.end);

    if (params.projectId) {
      queryParams.set("project", params.projectId);
    }

    queryParams.set("sort", params.sort);

    // Add fields
    for (const field of params.fields) {
      queryParams.append("field", field);
    }

    queryParams.set("referrer", SENTRY_MCP_SEARCH_EVENTS_REFERRER);

    return queryParams;
  }

  /**
   * Builds query parameters for the modern EAP API (used by spans/logs datasets).
   *
   * Includes dataset-specific parameters like sampling for spans.
   */
  private buildEapApiQuery(params: {
    query: string;
    fields: string[];
    limit: number;
    projectId?: string | undefined;
    dataset: "spans" | "logs";
    statsPeriod?: string | undefined;
    start?: string | undefined;
    end?: string | undefined;
    sort: string;
    crossEventQueries?: CrossEventQueries | undefined;
  }): URLSearchParams {
    const queryParams = new URLSearchParams();

    // Basic parameters
    queryParams.set("per_page", params.limit.toString());
    queryParams.set("query", params.query);
    queryParams.set("dataset", params.dataset);

    applyTimeParams(queryParams, params.statsPeriod, params.start, params.end);

    if (params.projectId) {
      queryParams.set("project", params.projectId);
    }

    // Dataset-specific parameters
    if (params.dataset === "spans") {
      queryParams.set("sampling", "NORMAL");
    }

    applyCrossEventQueries(queryParams, params.crossEventQueries);

    queryParams.set("sort", params.sort);

    // Add fields
    for (const field of params.fields) {
      queryParams.append("field", field);
    }

    queryParams.set("referrer", SENTRY_MCP_SEARCH_EVENTS_REFERRER);

    return queryParams;
  }

  /**
   * Searches for events in Sentry using the unified events API.
   * This method is used by the search_events tool for semantic search.
   *
   * Routes to the appropriate query builder based on dataset, even though
   * the underlying API endpoint is the same. This separation makes the code
   * cleaner and allows for future API divergence.
   */
  async searchEvents(
    {
      organizationSlug,
      query,
      fields,
      limit = 10,
      projectId,
      dataset = "spans",
      statsPeriod,
      start,
      end,
      sort = "-timestamp",
      crossEventQueries,
    }: {
      organizationSlug: string;
      query: string;
      fields: string[];
      limit?: number;
      projectId?: string | undefined;
      dataset?: EventsDataset;
      statsPeriod?: string;
      start?: string;
      end?: string;
      sort?: string;
      crossEventQueries?: CrossEventQueries | undefined;
    },
    opts?: RequestOptions,
  ) {
    let queryParams: URLSearchParams;
    const normalizedDataset = normalizeEventsDataset(dataset);

    if (
      normalizedDataset === "errors" ||
      normalizedDataset === "tracemetrics" ||
      normalizedDataset === "profiles"
    ) {
      // Use Discover API query builder
      queryParams = this.buildDiscoverApiQuery({
        query,
        fields,
        limit,
        projectId,
        dataset: normalizedDataset,
        statsPeriod,
        start,
        end,
        sort,
      });
    } else {
      // Use EAP API query builder for spans and logs
      queryParams = this.buildEapApiQuery({
        query,
        fields,
        limit,
        projectId,
        dataset: normalizedDataset,
        statsPeriod,
        start,
        end,
        sort,
        crossEventQueries,
      });
    }

    const apiUrl =
      // oxlint-disable-next-line toolkit/use-generated-operation -- listOrganizationEvents lacks sampling and the profiles dataset this method sends
      apiPath`/organizations/${organizationSlug}/events/` +
      `?${queryParams.toString()}`;
    return await this.requestJSON(apiUrl, undefined, opts);
  }

  /**
   * Fetch a timeseries (events-timeseries) for one or more axes, bucketed over
   * time. Buckets that may still receive data are flagged `incomplete`, and
   * `meta.ingestion` reports the measured ingestion delay when available.
   *
   * `interval` is optional: omit it to let Sentry pick a sensible bucket size
   * for the range (mirrors get_interval_from_range in the Sentry source).
   * Environment and other filters travel in `query`, same as searchEvents.
   */
  async getEventsTimeSeries(
    {
      organizationSlug,
      query,
      yAxis,
      axes,
      interval,
      projectId,
      dataset = "errors",
      statsPeriod,
      start,
      end,
      topEvents,
      crossEventQueries,
    }: {
      organizationSlug: string;
      query: string;
      interval?: string | undefined;
      projectId?: string | undefined;
      /** `issuePlatform` holds the events of every non-error issue. */
      dataset?: EventsDataset | "issuePlatform";
      statsPeriod?: string;
      start?: string;
      end?: string;
      /**
       * One series per value of `groupBy`, for the `limit` values with the
       * highest `rankBy` (default `yAxis`), without an "Other" series. A
       * `rankBy` other than `yAxis` is fetched as a second yAxis. Sentry only
       * sorts top events by a selected column, and the errors dataset selects
       * only the `groupBy` columns, so `rankBy` is sent as a `groupBy` too, as
       * the Sentry UI does.
       */
      topEvents?:
        | { groupBy: string; limit: number; rankBy?: string | undefined }
        | undefined;
      crossEventQueries?: CrossEventQueries | undefined;
    } & (
      | { yAxis: string | readonly [string, ...string[]]; axes?: never }
      | {
          axes: readonly [TimeSeriesAxis, ...TimeSeriesAxis[]];
          yAxis?: never;
          topEvents?: never;
        }
    ),
    opts?: RequestOptions,
  ) {
    const queryParams = new URLSearchParams();
    queryParams.set(
      "dataset",
      dataset === "issuePlatform" ? dataset : normalizeEventsDataset(dataset),
    );
    queryParams.set("query", query);
    const yAxes = typeof yAxis === "string" ? ([yAxis] as const) : yAxis;
    const requestAxes: readonly TimeSeriesAxis[] =
      axes ?? yAxes?.map((axis) => ({ yAxis: axis })) ?? [];
    for (const [index, axis] of requestAxes.entries()) {
      queryParams.append("yAxis", axis.yAxis);
      for (const transformation of axis.transformations ?? []) {
        queryParams.append(`transformations[${index}]`, transformation);
      }
    }
    if (topEvents && yAxes) {
      const rankBy = topEvents.rankBy ?? yAxes[0];
      if (!yAxes.includes(rankBy)) queryParams.append("yAxis", rankBy);
      queryParams.set("topEvents", String(topEvents.limit));
      queryParams.append("groupBy", topEvents.groupBy);
      queryParams.append("groupBy", rankBy);
      queryParams.set("sort", `-${rankBy}`);
      queryParams.set("excludeOther", "1");
    }
    // Omit interval to let Sentry pick a sensible bucket size for the range.
    if (interval) {
      queryParams.set("interval", interval);
    }
    applyCrossEventQueries(queryParams, crossEventQueries);
    applyTimeParams(queryParams, statsPeriod, start, end);
    if (projectId) {
      queryParams.set("project", projectId);
    }
    queryParams.set("referrer", SENTRY_MCP_SEARCH_EVENTS_REFERRER);

    const apiUrl =
      // oxlint-disable-next-line toolkit/use-generated-operation -- the operation lacks referrer, transformations[N>0], and the issuePlatform and profiles datasets
      apiPath`/organizations/${organizationSlug}/events-timeseries/` +
      `?${queryParams.toString()}`;
    const body = await this.requestJSON(apiUrl, undefined, opts);
    return EventsTimeSeriesResponseSchema.parse(body);
  }

  /**
   * Lists the newest timeseries annotations that overlap a window, newest
   * first. An annotation is an external event, not telemetry, that could
   * change how much data Sentry receives, such as a release, a feature flag
   * change, or an outage. Sentry 404s when the organization does not have the
   * annotations feature.
   *
   * @param params.projectId Numeric project ID; `-1` for every project the
   *   user can access. Org-wide and global annotations come back either way.
   * @param params.scopes Annotation scopes to include, such as `errors` and
   *   `global`
   * @param params.limit Maximum rows (Sentry allows 1-100)
   * @returns The rows, and a cursor when older rows exist
   * @see https://github.com/getsentry/sentry/blob/master/src/sentry/timeseries_annotations/endpoints/organization_timeseries_annotation_endpoint.py
   */
  async listTimeseriesAnnotations(
    {
      organizationSlug,
      projectId,
      scopes,
      limit,
      statsPeriod,
      start,
      end,
    }: {
      organizationSlug: string;
      projectId: number;
      scopes: readonly string[];
      limit: number;
      statsPeriod?: string | undefined;
      start?: string | undefined;
      end?: string | undefined;
    },
    opts?: RequestOptions,
  ) {
    const { data, response } = await listOrganizationTimeseriesAnnotations({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/timeseries-annotations/`,
        opts?.host,
      ),
      path: { organization_id_or_slug: organizationSlug },
      query: omitUndefined({
        per_page: limit,
        project: [projectId],
        scope: [...scopes],
        statsPeriod,
        start,
        end,
        sort: "-timestamp" as const,
      }),
      throwOnError: true,
    });
    return {
      annotations: TimeseriesAnnotationListSchema.parse(data),
      nextCursor: nextPageCursor(response),
    };
  }

  async getUsageByOutcome(
    {
      organizationSlug,
      projectId,
      category,
      statsPeriod,
      interval,
    }: {
      organizationSlug: string;
      projectId: string;
      category: "log_item" | "span";
      statsPeriod: string;
      interval: string;
    },
    opts?: RequestOptions,
  ): Promise<UsageByOutcome> {
    const queryParams = new URLSearchParams({
      project: projectId,
      category,
      field: "sum(quantity)",
      statsPeriod,
      interval,
    });
    queryParams.append("groupBy", "outcome");
    queryParams.append("groupBy", "reason");
    const body = await this.requestJSON(
      // oxlint-disable-next-line toolkit/use-generated-operation -- listOrganizationStatsV2's category enum lacks log_item and span
      apiPath`/organizations/${organizationSlug}/stats_v2/` +
        `?${queryParams.toString()}`,
      undefined,
      opts,
    );
    return UsageByOutcomeSchema.parse(body);
  }

  async getDroppedEvents(
    {
      organizationSlug,
      interval,
      projectId,
      environment,
      dataset = "spans",
      statsPeriod,
      start,
      end,
      outcome,
      reason,
    }: {
      organizationSlug: string;
      interval?: string | undefined;
      projectId?: string | string[] | undefined;
      environment?: string | string[] | undefined;
      dataset?: EventsDataset;
      statsPeriod?: string | undefined;
      start?: string | undefined;
      end?: string | undefined;
      outcome?: string | undefined;
      reason?: string | undefined;
    },
    opts?: RequestOptions,
  ) {
    const queryParams = new URLSearchParams();
    queryParams.set("dataset", normalizeEventsDataset(dataset));
    if (interval) {
      queryParams.set("interval", interval);
    }
    applyTimeParams(queryParams, statsPeriod, start, end);
    if (projectId) {
      const projectIds = Array.isArray(projectId) ? projectId : [projectId];
      for (const id of projectIds) {
        queryParams.append("project", id);
      }
    }
    if (environment) {
      const environments = Array.isArray(environment)
        ? environment
        : [environment];
      for (const environmentName of environments) {
        queryParams.append("environment", environmentName);
      }
    }
    if (outcome) {
      queryParams.set("outcome", outcome);
    }
    if (reason) {
      queryParams.set("reason", reason);
    }
    queryParams.set("referrer", SENTRY_MCP_SEARCH_EVENTS_REFERRER);

    const apiUrl =
      // oxlint-disable-next-line toolkit/use-generated-operation -- callers pass datasets and outcomes wider than the operation's enums
      apiPath`/organizations/${organizationSlug}/events-dropped/` +
      `?${queryParams.toString()}`;
    const body = await this.requestJSON(apiUrl, undefined, opts);
    return DroppedEventsResponseSchema.parse(body);
  }

  // POST https://us.sentry.io/api/0/issues/5485083130/autofix/
  async startAutofix(
    {
      organizationSlug,
      issueId,
      instruction,
    }: {
      organizationSlug: string;
      issueId: string;
      instruction?: string | undefined;
    },
    opts?: RequestOptions,
  ): Promise<AutofixRun> {
    const body = await this.requestJSON(
      apiPath`/organizations/${organizationSlug}/issues/${issueId}/autofix/`,
      {
        method: "POST",
        body: JSON.stringify({
          user_context: instruction || undefined,
        }),
      },
      opts,
    );
    return AutofixRunSchema.parse(body);
  }

  // GET https://us.sentry.io/api/0/issues/5485083130/autofix/
  async getAutofixState(
    {
      organizationSlug,
      issueId,
    }: {
      organizationSlug: string;
      issueId: string;
    },
    opts?: RequestOptions,
  ): Promise<AutofixRunState> {
    const { data } = await getOrganizationIssueAutofixState({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/issues/${issueId}/autofix/`,
        opts?.host,
      ),
      path: { organization_id_or_slug: organizationSlug, issue_id: issueId },
      throwOnError: true,
    });
    return AutofixRunStateSchema.parse(data);
  }

  /**
   * Retrieves high-level metadata about a trace.
   *
   * Returns statistics including span counts, error counts, transaction
   * breakdown, and operation type distribution for the specified trace.
   *
   * @param params Query parameters
   * @param params.organizationSlug Organization identifier
   * @param params.traceId Trace identifier (32-character hex string)
   * @param params.statsPeriod Optional stats period (e.g., "14d", "7d")
   * @param opts Request options
   * @returns Trace metadata with statistics
   *
   * @example
   * ```typescript
   * const traceMeta = await apiService.getTraceMeta({
   *   organizationSlug: "my-org",
   *   traceId: "a4d1aae7216b47ff8117cf4e09ce9d0a"
   * });
   * console.log(`Trace has ${traceMeta.span_count} spans`);
   * ```
   */
  async getTraceMeta(
    params: {
      organizationSlug: string;
      traceId: string;
      statsPeriod?: string;
    },
    opts?: RequestOptions,
  ): Promise<TraceMeta> {
    return await getTraceMeta(this.target(opts?.host), params, TraceMetaSchema);
  }

  /**
   * Retrieves the complete trace structure with all spans.
   *
   * Returns the hierarchical trace data including all spans, their timing
   * information, operation details, and nested relationships.
   *
   * @param params Query parameters
   * @param params.organizationSlug Organization identifier
   * @param params.traceId Trace identifier (32-character hex string)
   * @param params.limit Requested span-count hint (default: 1000). The server currently paginates trace data internally and may ignore this value.
   * @param params.project Project filter hint (-1 for all projects). The current organization trace endpoint ignores this value server-side.
   * @param params.statsPeriod Optional stats period (e.g., "14d", "7d")
   * @param opts Request options
   * @returns Complete trace tree structure
   *
   * @example
   * ```typescript
   * const trace = await apiService.getTrace({
   *   organizationSlug: "my-org",
   *   traceId: "a4d1aae7216b47ff8117cf4e09ce9d0a",
   *   limit: 1000
   * });
   * console.log(`Root spans: ${trace.length}`);
   * ```
   */
  async getTrace(
    params: {
      organizationSlug: string;
      traceId: string;
      limit?: number;
      project?: string;
      statsPeriod?: string;
    },
    opts?: RequestOptions,
  ): Promise<Trace> {
    return await getTrace(this.target(opts?.host), params, TraceSchema);
  }

  /**
   * Fetches all spans for one AI conversation within a relative or absolute time window.
   */
  async getAIConversation(
    {
      organizationSlug,
      conversationId,
      project = "-1",
      statsPeriod = "30d",
      start,
      end,
      perPage = 1000,
      maxPages = 10,
    }: {
      organizationSlug: string;
      conversationId: string;
      project?: string | string[];
      statsPeriod?: string;
      start?: string | undefined;
      end?: string | undefined;
      perPage?: number;
      maxPages?: number;
    },
    opts?: RequestOptions,
  ): Promise<AIConversationDetails> {
    const spans: AIConversationSpanList = [];
    let title: string | null = null;
    let cursor: string | null = null;

    const time = timeQuery(start || end ? undefined : statsPeriod, start, end);
    const client = this.sdkClient(
      apiPath`/organizations/${organizationSlug}/agents/conversations/${conversationId}/`,
      opts?.host,
    );
    for (let page = 0; page < maxPages; page++) {
      // oxlint-disable-next-line no-await-in-loop -- cursor pagination: each page needs the previous page's cursor
      const { data, response } = await retrieveOrganizationAiConversation({
        client,
        path: {
          organization_id_or_slug: organizationSlug,
          conversation_id: conversationId,
        },
        query: omitUndefined({
          per_page: perPage,
          project: Array.isArray(project) ? project : [project],
          cursor: cursor ?? undefined,
          ...time,
        }),
        throwOnError: true,
      });
      const details = AIConversationDetailsResponseSchema.parse(data);
      // Pages repeat the same conversation-scoped title.
      title = details.title;
      spans.push(...details.spans);

      cursor = nextPageCursor(response);
      if (!cursor) {
        break;
      }
    }

    return {
      conversationId,
      title,
      spans,
    };
  }

  /**
   * Searches Sentry AI Conversations using the conversation list endpoint and
   * returns the current page plus cursor metadata from the response headers.
   */
  async searchAIConversations(
    {
      organizationSlug,
      query,
      project,
      environment,
      statsPeriod,
      start,
      end,
      sort,
      limit,
      cursor,
    }: {
      organizationSlug: string;
      query?: string | undefined;
      project?: string | string[] | undefined;
      environment?: string | string[] | undefined;
      statsPeriod?: string | undefined;
      start?: string | undefined;
      end?: string | undefined;
      /** A field from AI_CONVERSATIONS_SORT_FIELDS, `-` prefixed for descending. */
      sort?: AIConversationSort | undefined;
      limit?: number;
      cursor?: string | undefined;
    },
    opts?: RequestOptions,
  ): Promise<{
    conversations: AIConversationSummary[];
    nextCursor: string | null;
  }> {
    const { data, response } = await listOrganizationAiConversations({
      client: this.sdkClient(
        apiPath`/organizations/${organizationSlug}/agents/conversations/`,
        opts?.host,
      ),
      path: { organization_id_or_slug: organizationSlug },
      query: omitUndefined({
        query: query || undefined,
        project: project ? [project].flat() : undefined,
        environment: environment ? [environment].flat() : undefined,
        sort: sort || undefined,
        per_page: limit,
        cursor: cursor || undefined,
        ...timeQuery(statsPeriod, start, end),
      }),
      throwOnError: true,
    });

    return {
      conversations: AIConversationSummaryListSchema.parse(data),
      nextCursor: nextPageCursor(response),
    };
  }

  /**
   * Retrieves flamegraph data for a transaction.
   *
   * Flamegraphs provide pre-aggregated CPU profiling data including:
   * - Unique call stack patterns (samples)
   * - Performance statistics (counts, durations, percentiles)
   * - Frame metadata (file, function, is_application)
   *
   * This is the primary data source for profile analysis as it includes
   * aggregated hot paths and percentile calculations (p75, p95, p99).
   *
   * @param params Query parameters
   * @param params.organizationSlug Organization identifier
   * @param params.projectId Project ID or slug
   * @param params.transactionName Transaction name to analyze (e.g., "/api/users")
   * @param params.statsPeriod Time period for analysis (e.g., "7d", "14d", "30d")
   * @param opts Request options
   * @returns Flamegraph with pre-aggregated profiling data
   *
   * @example
   * ```typescript
   * const flamegraph = await apiService.getFlamegraph({
   *   organizationSlug: "my-org",
   *   projectId: 1,
   *   transactionName: "/api/users",
   *   statsPeriod: "7d"
   * });
   * console.log(`Analyzed ${flamegraph.profiles.length} profiles`);
   * ```
   */
  async getFlamegraph(
    params: {
      organizationSlug: string;
      projectId: string | number;
      transactionName: string;
      statsPeriod?: string;
    },
    opts?: RequestOptions,
  ): Promise<Flamegraph> {
    return await getFlamegraph(
      this.target(opts?.host),
      params,
      FlamegraphSchema,
    );
  }

  async getTransactionProfile(
    params: {
      organizationSlug: string;
      projectSlugOrId: string | number;
      profileId: string;
    },
    opts?: RequestOptions,
  ): Promise<TransactionProfile | LegacySpeedscopeProfile> {
    // Legacy (e.g. Android) profiles are returned as speedscope output even
    // when `format=sample` is requested, so they have no `profile` key.
    return await getTransactionProfile(
      this.target(opts?.host),
      params,
      TransactionProfileResponseSchema,
    );
  }

  /**
   * Retrieves raw profile chunk data for detailed analysis.
   *
   * Profile chunks contain:
   * - frames: All unique stack frames
   * - samples: Individual sample points with timestamps
   * - stacks: Arrays of frame indices forming call stacks
   * - thread_metadata: Information about profiled threads
   *
   * This is used for deep-dive analysis when flamegraph data isn't sufficient.
   * Most use cases should use getFlamegraph() instead, as it provides
   * pre-aggregated data that's easier to work with.
   *
   * @param params Query parameters
   * @param params.organizationSlug Organization identifier
   * @param params.profilerId Profiler ID from flamegraph output
   * @param params.projectId Project ID or slug
   * @param params.start Start time (ISO format)
   * @param params.end End time (ISO format)
   * @param opts Request options
   * @returns Raw profile chunk data
   * @throws ApiNotFoundError if no profile chunk is found
   *
   * @example
   * ```typescript
   * const chunk = await apiService.getProfileChunk({
   *   organizationSlug: "my-org",
   *   profilerId: "041bde57b9844e36b8b7e5734efae5f7",
   *   projectId: 1,
   *   start: "2024-01-01T00:00:00Z",
   *   end: "2024-01-01T01:00:00Z"
   * });
   * if (!isLegacySpeedscopeProfile(chunk)) {
   *   console.log(`Chunk has ${chunk.profile.samples.length} samples`);
   * }
   * ```
   */
  async getProfileChunk(
    params: {
      organizationSlug: string;
      profilerId: string;
      projectId: string | number;
      start: string;
      end: string;
    },
    opts?: RequestOptions,
  ): Promise<ProfileChunk | LegacySpeedscopeProfile> {
    const response = await getProfileChunks(
      this.target(opts?.host),
      params,
      ProfileChunkResponseSchema,
    );
    // Normalize the Sentry {chunk: ...} wrapper to the internal chunks array.
    const [chunk] = response.chunks;
    if (!chunk) {
      throw new ApiNotFoundError(
        `No profile chunk found for profiler_id ${params.profilerId}`,
        undefined,
        response,
      );
    }
    if (isLegacySpeedscopeProfile(chunk)) return chunk;

    return {
      ...chunk,
      // Sentry's frontend does the same query-param backfill for continuous
      // profile chunks because profiling-service may omit profiler_id.
      profiler_id: chunk.profiler_id ?? params.profilerId,
    };
  }

  getPreprodSnapshotUrl(organizationSlug: string, snapshotId: string): string {
    return getPreprodSnapshotUrlUtil(
      this.host,
      organizationSlug,
      snapshotId,
      this.protocol,
    );
  }

  async getSnapshotDetails(params: {
    organizationSlug: string;
    snapshotId: string;
    compactMetadata?: boolean;
  }): Promise<unknown> {
    return await getSnapshot(this.target(), params);
  }

  async approveSnapshot(
    {
      organizationSlug,
      snapshotId,
    }: { organizationSlug: string; snapshotId: string },
    opts?: RequestOptions,
  ): Promise<string> {
    const body = await this.requestJSON(
      apiPath`/organizations/${organizationSlug}/preprodartifacts/${snapshotId}/approve/`,
      {
        method: "POST",
        body: JSON.stringify({ feature_type: "snapshots" }),
      },
      opts,
    );
    return z.object({ detail: z.string() }).parse(body).detail;
  }

  async getSnapshotImageDetail(params: {
    organizationSlug: string;
    snapshotId: string;
    imageIdentifier: string;
  }): Promise<unknown> {
    return await getSnapshotImage(this.target(), params);
  }

  async fetchImageByUrl(
    imageUrl: string,
  ): Promise<{ blob: Blob; contentType: string }> {
    const response = imageUrl.startsWith("https://")
      ? await fetch(imageUrl, this.signal ? { signal: this.signal } : {})
      : await this.request(
          imageUrl.startsWith(API_BASE_PATH)
            ? imageUrl.slice(API_BASE_PATH.length)
            : imageUrl,
          undefined,
          { stream: true },
        );
    if (!response.ok) {
      throw new Error(
        `Failed to fetch image: ${response.status} ${response.statusText}`,
      );
    }
    const blob = await response.blob();
    let contentType = response.headers.get("content-type") ?? "";
    if (!contentType.startsWith("image/")) {
      const { detectImageMimeType } = await import("../internal/blob-utils.js");
      contentType = (await detectImageMimeType(blob)) ?? contentType;
    }
    return { blob, contentType };
  }

  async getLatestBaseSnapshot(params: {
    organizationSlug: string;
    appId: string;
    branch?: string | undefined;
    project?: string | undefined;
    projectSlug?: string | undefined;
    compactMetadata?: boolean;
  }): Promise<unknown> {
    return await getLatestBaseSnapshot(this.target(), omitUndefined(params));
  }
}
