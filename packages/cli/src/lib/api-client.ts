/**
 * Sentry API Client — barrel re-export
 *
 * All domain modules are re-exported here so existing imports
 * (`import { ... } from "./api-client.js"`) continue to work.
 *
 * Domain modules live in `src/lib/api/` and are organized by entity:
 * - infrastructure: shared helpers, types, constants, raw request functions
 * - conversations: agent conversation listing and detail
 * - organizations: org CRUD and region discovery
 * - projects: project CRUD, search, DSN keys
 * - teams: team CRUD, project teams
 * - repositories: repository listing
 * - integrations: installed integration listing and removal
 * - issues: issue listing, lookup, status updates
 * - issue-tags: issue tag distributions
 * - events: event retrieval and resolution
 * - replays: replay listing and detail lookup
 * - traces: trace details and transactions
 * - logs: log listing, detailed fetch, trace-logs
 * - seer: Seer AI root cause analysis and planning
 * - trials: product trial management
 * - users: current user info
 */

export {
  createIssueAlertRule,
  createMetricAlertRule,
  deleteIssueAlertRule,
  deleteMetricAlertRule,
  getIssueAlertRule,
  getIssueAlertWorkflowDocument,
  getMetricAlertRule,
  getMetricAlertRuleDocument,
  type IssueAlertRule,
  listIssueAlertsPaginated,
  listMetricAlertsPaginated,
  type MetricAlertRule,
  putMetricAlertRule,
  resolveErrorDetectorId,
  updateIssueAlertRule,
} from "./api/alerts.js";
export {
  getConversationSpans,
  listConversations,
} from "./api/conversations.js";
export {
  createDashboard,
  getDashboard,
  listDashboardRevisionsPaginated,
  listDashboardsPaginated,
  queryAllWidgets,
  type DashboardDroppedData,
  queryDashboardDroppedData,
  restoreDashboardRevision,
  updateDashboard,
} from "./api/dashboards.js";
export {
  type DroppedEventsOptions,
  getDroppedEvents,
} from "./api/dropped-events.js";
export { getCurrentAuthScopes } from "./api/auth.js";
export { isNotFoundApiError } from "./api/error-guards.js";
export {
  type EventCommitters,
  getEventCommitters,
  getStacktraceLink,
} from "./api/event-context.js";
export {
  getMemberTeams,
  listMembers,
  listMembersPaginated,
  listProjectMembers,
  type SentryMember,
} from "./api/members.js";
export {
  downloadEventAttachment,
  findEventAcrossOrgs,
  getEvent,
  getEventAttachment,
  getEventAttachmentBytes,
  getLatestEvent,
  listEventAttachments,
  listIssueEvents,
  type ResolvedEvent,
  resolveEventInOrg,
} from "./api/events.js";
export type {
  EventsTimeSeriesResponse,
  ExploreTimeSeriesQueryOptions,
  MetricMeta,
} from "./api/explore.js";
export {
  EXPLORE_TOP_EVENTS,
  MAX_TOP_EVENTS,
  queryEvents,
  queryEventsTimeSeries,
  queryMetricsMeta,
} from "./api/explore.js";
export {
  buildFeedbackQuery,
  type FeedbackPage,
  type FeedbackStatus,
  type ListFeedbackOptions,
  listFeedback,
} from "./api/feedback.js";
export {
  API_MAX_PER_PAGE,
  type ApiRequestOptions,
  apiRequest,
  apiRequestToRegion,
  apiRequestToRegionNoContent,
  appendSearchParams,
  autoPaginate,
  buildSearchParams,
  consumeCursorPage,
  decodePageCursor,
  isTextualContentType,
  ORG_FANOUT_CONCURRENCY,
  type CursorPosition,
  type PaginatedResponse,
  parseLinkHeader,
  type PreparedRawApiRequest,
  prepareRawApiRequest,
  rawApiRequest,
  rawForbiddenHint,
} from "./api/infrastructure.js";
export { listAppIssueLinks } from "./api/issue-app-links.js";
export {
  getIssueActivity,
  type IssueActivity,
  type IssueActivityData,
  listIssueComments,
  listIssueUserReports,
  type UserReport,
} from "./api/issue-activity.js";
export {
  createIssueNote,
  type IssueNote,
  isDuplicateNoteError,
} from "./api/issue-notes.js";
export { getIssueTag } from "./api/issue-tags.js";
export {
  getRelatedIssues,
  ISSUE_RELATION_TYPES,
  type IssueRelationType,
  parseIssueRelationTypes,
} from "./api/related-issues.js";
export {
  buildIssueListCollapse,
  findIssueInOrgs,
  getIssueByShortId,
  getIssueInOrg,
  getSharedIssue,
  type IgnoreStatusDetails,
  ISSUE_DETAIL_COLLAPSE,
  type IssueCollapseField,
  type IssueSort,
  type IssuesPage,
  listIssuesAllPages,
  listIssuesPaginated,
  type MergeIssuesResult,
  mergeIssues,
  type ParsedResolveSpec,
  parseResolveSpec,
  RESOLVE_COMMIT_EXPLICIT_PREFIX,
  RESOLVE_COMMIT_SENTINEL,
  RESOLVE_NEXT_RELEASE_SENTINEL,
  type ResolveCommitSpec,
  type ResolveStatusDetails,
  tryGetIssueByShortId,
  updateIssue,
  updateIssueStatus,
} from "./api/issues.js";
export {
  getLogItemDetail,
  getLogs,
  type LogSortDirection,
  listLogs,
  listTraceLogs,
} from "./api/logs.js";
export {
  getMonitor,
  listMonitors,
  listMonitorsPaginated,
} from "./api/monitors.js";
export {
  checkTokenAccess,
  getOrganization,
  listOrganizations,
  listOrganizationsPage,
  listOrganizationsUncached,
} from "./api/organizations.js";
export {
  type CreatedProjectDetails,
  createProject,
  createProjectWithAutoTeam,
  createProjectWithDsn,
  deleteProject,
  findProjectByDsn,
  findProjectsByPattern,
  findProjectsBySlug,
  getProject,
  getProjectKeys,
  listProjects,
  listProjectsAllPages,
  listProjectsPaginated,
  MEMBER_PROJECT_CREATION_DISABLED_DETAIL,
  matchesWordBoundary,
  type ProjectSearchResult,
  type ProjectUpdate,
  type ProjectWithOrg,
  resolveOrgDisplayName,
  searchProjects,
  tryGetPrimaryDsn,
  updateProject,
} from "./api/projects.js";
export {
  correctRefRepositories,
  createRelease,
  createReleaseDeploy,
  deleteRelease,
  explainSetCommitsError,
  getPreviousReleaseCommit,
  getRelease,
  type ListReleasesOptions,
  listProjectEnvironments,
  listReleaseCommitsPaginated,
  listReleaseDeploys,
  listReleasesForProject,
  listReleasesPaginated,
  NO_REPO_INTEGRATIONS_MESSAGE,
  RELEASE_HEALTH_PERIODS,
  type ReleaseHealthPeriod,
  type ReleaseSortValue,
  setCommitsAuto,
  setCommitsLocal,
  setCommitsWithRefs,
  updateRelease,
} from "./api/releases.js";
export {
  findTraceReplay,
  getReplay,
  getReplayRecordingSegments,
  isReplaySortValue,
  type ListReplaysOptions,
  listReplayIdsForIssue,
  listReplays,
  REPLAY_SORT_FIELDS,
  type ReplaySortField,
  type ReplaySortValue,
  resolveReplay,
} from "./api/replays.js";
export {
  createGithubInstallSession,
  deleteIntegration,
  getGithubInstallSession,
  getIntegration,
  type GithubInstallSession,
  type GithubInstallSessionState,
  listIntegrations,
  listIntegrationsPaginated,
} from "./api/integrations.js";
export {
  createOrgAuthToken,
  deleteOrgAuthToken,
  listOrgAuthTokens,
} from "./api/org-auth-tokens.js";
export {
  findRepositoryProjects,
  findSentryRepository,
  listAllRepositories,
  listRepositories,
  listRepositoriesCached,
  listRepositoriesPaginated,
} from "./api/repositories.js";
export {
  getAutofixState,
  triggerRootCauseAnalysis,
  triggerSolutionPlanning,
} from "./api/seer.js";
export {
  addTeamToProject,
  createTeam,
  listProjectTeams,
  listTeams,
  listTeamsPaginated,
  removeTeamFromProject,
} from "./api/teams.js";
export type {
  FetchMultiSpanDetailsOptions,
  ListTraceItemAttributesOptions,
  TraceItemAttribute,
  TraceItemAttributeContext,
  TraceItemAttributeDataset,
  TraceItemAttributeDefinition,
  TraceItemAttributeValueType,
  TraceItemDetail,
} from "./api/traces.js";
export {
  attributesToDict,
  fetchMultiSpanDetails,
  getDetailedTrace,
  getSpanDetails,
  getTraceItemAttributeDetails,
  getTraceMeta,
  listSpans,
  listTraceItemAttributes,
  listTransactions,
  normalizeTraceSpan,
  REDUNDANT_DETAIL_ATTRS,
} from "./api/traces.js";
export {
  getCustomerTrialInfo,
  getProductTrials,
  startProductTrial,
} from "./api/trials.js";
export { getCurrentUser } from "./api/users.js";
