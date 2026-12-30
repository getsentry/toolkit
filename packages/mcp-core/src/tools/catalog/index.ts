import whoami from "./whoami";
import getSentryMcpInfo from "./get-sentry-mcp-info";
import findOrganizations from "./find-organizations";
import findTeams from "./find-teams";
import findProjectMembers from "./find-project-members";
import findProjects from "./find-projects";
import findReleases from "./find-releases";
import getReleaseDetails from "./get-release-details";
import findDashboards from "./find-dashboards";
import getDashboardDetails from "./get-dashboard-details";
import createDashboard from "./create-dashboard";
import updateDashboard from "./update-dashboard";
import deleteAttributeContext from "./delete-attribute-context";
import deleteDashboard from "./delete-dashboard";
import createExploreSavedQuery from "./create-explore-saved-query";
import getExploreSavedQuery from "./get-explore-saved-query";
import updateExploreSavedQuery from "./update-explore-saved-query";
import findMonitors from "./find-monitors";
import getMonitorDetails from "./get-monitor-details";
import createMonitor from "./create-monitor";
import deleteMonitorEnvironment from "./delete-monitor-environment";
import findUptimeMonitors from "./find-uptime-monitors";
import getUptimeMonitorDetails from "./get-uptime-monitor-details";
import findMetricMonitors from "./find-metric-monitors";
import getMetricMonitorDetails from "./get-metric-monitor-details";
import createMetricMonitor from "./create-metric-monitor";
import updateMetricMonitor from "./update-metric-monitor";
import deleteMetricMonitor from "./delete-metric-monitor";
import createUptimeMonitor from "./create-uptime-monitor";
import updateUptimeMonitor from "./update-uptime-monitor";
import deleteUptimeMonitor from "./delete-uptime-monitor";
import findAlertRules from "./find-alert-rules";
import getAlertRule from "./get-alert-rule";
import getAlertOptions from "./get-alert-options";
import updateAlertRule from "./update-alert-rule";
import createAlertRule from "./create-alert-rule";
import deleteAlertRule from "./delete-alert-rule";
import findInvestigations from "./find-investigations";
import getInvestigation from "./get-investigation";
import getIssueDetails from "./get-issue-details";
import getEventStacktrace from "./get-event-stacktrace";
import getIssueActivity from "./get-issue-activity";
import getIssueBreadcrumbs from "./get-issue-breadcrumbs";
import getIssueTagValues from "./get-issue-tag-values";
import getIssueUserReports from "./get-issue-user-reports";
import getTraceDetails from "./get-trace-details";
import getTransactionProfile from "./get-transaction-profile";
import getSpanDetails from "./get-span-details";
import getReplayDetails from "./get-replay-details";
import getEventAttachment from "./get-event-attachment";
import updateIssue from "./update-issue";
import linkIssue from "./link-issue";
import unlinkIssue from "./unlink-issue";
import searchEvents from "./search-events";
import searchErrors from "./search-errors";
import renderIssueChart from "./render-issue-chart";
import renderSentryChart from "./render-sentry-chart";
import searchLogs from "./search-logs";
import searchTraces from "./search-traces";
import searchMetrics from "./search-metrics";
import searchProfiles from "./search-profiles";
import searchReplays from "./search-replays";
import findDroppedEvents from "./find-dropped-events";
import createTeam from "./create-team";
import createProject from "./create-project";
import updateProject from "./update-project";
import addTeamToProject from "./add-team-to-project";
import removeTeamFromProject from "./remove-team-from-project";
import createDsn from "./create-dsn";
import findDsns from "./find-dsns";
import updateDsn from "./update-dsn";
import analyzeIssueWithSeer from "./analyze-issue-with-seer";
import searchDocs from "./search-docs";
import getDoc from "./get-doc";
import searchIssues from "./search-issues";
import findRelatedIssues from "./find-related-issues";
import searchIssueEvents from "./search-issue-events";
import getProfileDetails from "./get-profile-details";
import getSentryResource from "./get-sentry-resource";
import getSnapshot from "./get-snapshot";
import approveSnapshot from "./approve-snapshot";
import getSnapshotImage from "./get-snapshot-image";
import getLatestBaseSnapshot from "./get-latest-base-snapshot";
import getAgentConversationDetails from "./get-agent-conversation-details";
import searchAgentConversations from "./search-agent-conversations";
import searchAgentNames from "./search-agent-names";
import addIssueNote from "./add-issue-note";
import findInboxItems from "./find-inbox-items";
import onboardingStatusUpdate from "./onboarding-status-update";
import searchAttributes from "./search-attributes";
import updateAttribute from "./update-attribute";
import submitFeedbackToSentryTeam from "./submit-feedback-to-sentry-team";
import { withFreshReadInput } from "../../internal/fresh-reads";
import type { ToolConfig } from "../types";

const legacyGetAIConversationDetails = {
  ...getAgentConversationDetails,
  name: "get_ai_conversation_details",
  title: "Get AI Conversation Details (Deprecated)",
  includeInAccessDefinitions: false,
  deprecated: { replacedBy: ["get_agent_conversation_details"] },
  description:
    "Deprecated alias for get_agent_conversation_details; use that tool instead.",
} satisfies ToolConfig;

const legacySearchAIConversations = {
  ...searchAgentConversations,
  name: "search_ai_conversations",
  title: "Search AI Conversations (Deprecated)",
  includeInAccessDefinitions: false,
  deprecated: { replacedBy: ["search_agent_conversations"] },
  description:
    "Deprecated alias for search_agent_conversations; use that tool instead.",
} satisfies ToolConfig;

// The docs tools read docs.sentry.io, not the Sentry API, so they have no
// cached reads to bypass.
const DOCS_TOOL_NAMES = new Set(["search_docs", "get_doc"]);

/** Give every read tool that calls the Sentry API the shared `fresh` input. */
function withFreshReadInputs<T extends Record<string, ToolConfig>>(
  tools: T,
): T {
  return Object.fromEntries(
    Object.entries(tools).map(([key, tool]) => [
      key,
      tool.annotations.readOnlyHint &&
      tool.annotations.openWorldHint &&
      !DOCS_TOOL_NAMES.has(tool.name)
        ? withFreshReadInput(tool)
        : tool,
    ]),
  ) as T;
}

/**
 * Catalog of ordinary Sentry MCP operations.
 *
 * These tools are searchable/executable through search_sentry_tools and execute_sentry_tool.
 * A central subset is also exposed directly via tools/list in surfaces.ts.
 *
 * Wrapper tools such as search_sentry_tools and execute_sentry_tool intentionally
 * live outside this catalog.
 */
const catalogTools = withFreshReadInputs({
  whoami,
  find_organizations: findOrganizations,
  find_teams: findTeams,
  find_project_members: findProjectMembers,
  find_projects: findProjects,
  find_releases: findReleases,
  get_release_details: getReleaseDetails,
  find_dashboards: findDashboards,
  get_dashboard_details: getDashboardDetails,
  create_dashboard: createDashboard,
  update_dashboard: updateDashboard,
  delete_attribute_context: deleteAttributeContext,
  delete_dashboard: deleteDashboard,
  create_explore_saved_query: createExploreSavedQuery,
  get_explore_saved_query: getExploreSavedQuery,
  update_explore_saved_query: updateExploreSavedQuery,
  find_monitors: findMonitors,
  get_monitor_details: getMonitorDetails,
  create_monitor: createMonitor,
  delete_monitor_environment: deleteMonitorEnvironment,
  find_uptime_monitors: findUptimeMonitors,
  get_uptime_monitor_details: getUptimeMonitorDetails,
  find_metric_monitors: findMetricMonitors,
  get_metric_monitor_details: getMetricMonitorDetails,
  create_metric_monitor: createMetricMonitor,
  update_metric_monitor: updateMetricMonitor,
  delete_metric_monitor: deleteMetricMonitor,
  create_uptime_monitor: createUptimeMonitor,
  update_uptime_monitor: updateUptimeMonitor,
  delete_uptime_monitor: deleteUptimeMonitor,
  find_alert_rules: findAlertRules,
  get_alert_rule: getAlertRule,
  get_alert_options: getAlertOptions,
  update_alert_rule: updateAlertRule,
  create_alert_rule: createAlertRule,
  delete_alert_rule: deleteAlertRule,
  find_investigations: findInvestigations,
  get_investigation: getInvestigation,
  get_issue_details: getIssueDetails,
  get_event_stacktrace: getEventStacktrace,
  get_issue_activity: getIssueActivity,
  get_issue_breadcrumbs: getIssueBreadcrumbs,
  get_issue_user_reports: getIssueUserReports,
  get_issue_tag_values: getIssueTagValues,
  get_trace_details: getTraceDetails,
  get_span_details: getSpanDetails,
  get_replay_details: getReplayDetails,
  get_event_attachment: getEventAttachment,
  update_issue: updateIssue,
  link_issue: linkIssue,
  unlink_issue: unlinkIssue,
  search_attributes: searchAttributes,
  update_attribute: updateAttribute,
  search_errors: searchErrors,
  search_logs: searchLogs,
  search_traces: searchTraces,
  search_metrics: searchMetrics,
  search_profiles: searchProfiles,
  search_replays: searchReplays,
  search_events: searchEvents,
  render_sentry_chart: renderSentryChart,
  render_issue_chart: renderIssueChart,
  create_team: createTeam,
  create_project: createProject,
  update_project: updateProject,
  add_team_to_project: addTeamToProject,
  remove_team_from_project: removeTeamFromProject,
  create_dsn: createDsn,
  find_dsns: findDsns,
  update_dsn: updateDsn,
  analyze_issue_with_seer: analyzeIssueWithSeer,
  search_docs: searchDocs,
  get_doc: getDoc,
  search_issues: searchIssues,
  find_related_issues: findRelatedIssues,
  search_issue_events: searchIssueEvents,
  find_dropped_events: findDroppedEvents,
  get_transaction_profile: getTransactionProfile,
  get_profile_details: getProfileDetails,
  get_sentry_mcp_info: getSentryMcpInfo,
  get_sentry_resource: getSentryResource,
  get_snapshot: getSnapshot,
  approve_snapshot: approveSnapshot,
  get_snapshot_image: getSnapshotImage,
  get_latest_base_snapshot: getLatestBaseSnapshot,
  get_agent_conversation_details: getAgentConversationDetails,
  get_ai_conversation_details: legacyGetAIConversationDetails,
  search_agent_conversations: searchAgentConversations,
  search_agent_names: searchAgentNames,
  search_ai_conversations: legacySearchAIConversations,
  add_issue_note: addIssueNote,
  find_inbox_items: findInboxItems,
  onboarding_status_update: onboardingStatusUpdate,
  submit_feedback_to_sentry_team: submitFeedbackToSentryTeam,
} as const satisfies Record<string, ToolConfig>);

export default catalogTools;
export type CatalogToolName = keyof typeof catalogTools;
