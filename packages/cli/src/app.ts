import { conversationRoute } from "./commands/agent-conversation/index.js";
import { listCommand as conversationListCommand } from "./commands/agent-conversation/list.js";
import { alertRoute } from "./commands/alert/index.js";
import { apiCommand } from "./commands/api.js";
import { attributeRoute } from "./commands/attribute/index.js";
import { listCommand as attributeListCommand } from "./commands/attribute/list.js";
import { authRoute } from "./commands/auth/index.js";
import { whoamiCommand } from "./commands/auth/whoami.js";
import { bashHookCommand } from "./commands/bash-hook.js";
import { buildRoute } from "./commands/build/index.js";
import { cliRoute } from "./commands/cli/index.js";
import { codeMappingRoute } from "./commands/code-mapping/index.js";
import { dartSymbolMapRoute } from "./commands/debug-file/dart-symbol-map/index.js";
import { dashboardRoute } from "./commands/dashboard/index.js";
import { listCommand as dashboardListCommand } from "./commands/dashboard/list.js";
import { debugFileRoute } from "./commands/debug-file/index.js";
import { docsRoute } from "./commands/docs/index.js";
import { dsnRoute } from "./commands/dsn/index.js";
import { listCommand as dsnListCommand } from "./commands/dsn/list.js";
import { eventRoute } from "./commands/event/index.js";
import { listCommand as eventListCommand } from "./commands/event/list.js";
import { exploreCommand } from "./commands/explore.js";
import { feedbackRoute } from "./commands/feedback/index.js";
import { gamesRoute } from "./commands/games/index.js";
import { helpCommand } from "./commands/help.js";
import { infoCommand } from "./commands/info.js";
import { initCommand } from "./commands/init.js";
import { integrationRoute } from "./commands/integration/index.js";
import { listCommand as integrationListCommand } from "./commands/integration/list.js";
import { issueRoute } from "./commands/issue/index.js";
import { listCommand as issueListCommand } from "./commands/issue/list.js";
import { localRoute } from "./commands/local/index.js";
import { logRoute } from "./commands/log/index.js";
import { listCommand as logListCommand } from "./commands/log/list.js";
import { memberRoute } from "./commands/member/index.js";
import { listCommand as memberListCommand } from "./commands/member/list.js";
import { mcpCommand } from "./commands/mcp.js";
import { monitorRoute } from "./commands/monitor/index.js";
import { listCommand as monitorListCommand } from "./commands/monitor/list.js";
import { orgRoute } from "./commands/org/index.js";
import { listCommand as orgListCommand } from "./commands/org/list.js";
import { platformRoute } from "./commands/platform/index.js";
import { listCommand as platformListCommand } from "./commands/platform/list.js";
import { proguardRoute } from "./commands/debug-file/proguard/index.js";
import { projectRoute } from "./commands/project/index.js";
import { listCommand as projectListCommand } from "./commands/project/list.js";
import { reactNativeRoute } from "./commands/sourcemap/react-native/index.js";
import { releaseRoute } from "./commands/release/index.js";
import { listCommand as releaseListCommand } from "./commands/release/list.js";
import { replayRoute } from "./commands/replay/index.js";
import { listCommand as replayListCommand } from "./commands/replay/list.js";
import { repoRoute } from "./commands/repo/index.js";
import { listCommand as repoListCommand } from "./commands/repo/list.js";
import { schemaCommand } from "./commands/schema.js";
import { sendEnvelopeCommand } from "./commands/send-envelope.js";
import { sendEventCommand } from "./commands/send-event.js";
import { snapshotRoute } from "./commands/snapshot/index.js";
import { listCommand as snapshotListCommand } from "./commands/snapshot/list.js";
import { sourcemapRoute } from "./commands/sourcemap/index.js";
import { spanRoute } from "./commands/span/index.js";
import { listCommand as spanListCommand } from "./commands/span/list.js";
import { statusRoute } from "./commands/status/index.js";
import { teamRoute } from "./commands/team/index.js";
import { listCommand as teamListCommand } from "./commands/team/list.js";
import { tokenRoute } from "./commands/token/index.js";
import { listCommand as tokenListCommand } from "./commands/token/list.js";
import { traceRoute } from "./commands/trace/index.js";
import { listCommand as traceListCommand } from "./commands/trace/list.js";
import { trialRoute } from "./commands/trial/index.js";
import { listCommand as trialListCommand } from "./commands/trial/list.js";
import { wasmSplitCommand } from "./commands/debug-file/wasm/split.js";
import { wizardCommand } from "./commands/wizard.js";
import { buildSentryApp, buildSentryRoutes } from "./app-root.js";
import { registerGraphicsBanner } from "./graphics-banner.js";
import { runningDaemonUrl } from "./commands/local/server-url.js";
import { setLocalServerLocator } from "./lib/local-server.js";

/**
 * Top-level route map containing all CLI commands. Keep it in the order and
 * with the names of `COMMAND_MANIFEST` (`command-manifest.ts`), which lists
 * the same modules for loading one route at a time.
 */
export const routes = buildSentryRoutes({
  help: helpCommand,
  alert: alertRoute,
  attribute: attributeRoute,
  auth: authRoute,
  build: buildRoute,
  cli: cliRoute,
  "code-mapping": codeMappingRoute,
  "code-mappings": codeMappingRoute,
  "agent-conversation": conversationRoute,
  "debug-file": debugFileRoute,
  "debug-files": debugFileRoute,
  dashboard: dashboardRoute,
  docs: docsRoute,
  dsn: dsnRoute,
  member: memberRoute,
  org: orgRoute,
  platform: platformRoute,
  project: projectRoute,
  replay: replayRoute,
  release: releaseRoute,
  repo: repoRoute,
  team: teamRoute,
  token: tokenRoute,
  integration: integrationRoute,
  issue: issueRoute,
  event: eventRoute,
  events: eventListCommand,
  explore: exploreCommand,
  feedback: feedbackRoute,
  games: gamesRoute,
  log: logRoute,
  mcp: mcpCommand,
  monitor: monitorRoute,
  snapshot: snapshotRoute,
  sourcemap: sourcemapRoute,
  sourcemaps: sourcemapRoute,
  span: spanRoute,
  status: statusRoute,
  trace: traceRoute,
  trial: trialRoute,
  init: initCommand,
  wizard: wizardCommand,
  info: infoCommand,
  local: localRoute,
  api: apiCommand,
  schema: schemaCommand,
  // Backward-compat aliases for old sentry-cli — hidden from help
  "send-event": sendEventCommand,
  "send-envelope": sendEnvelopeCommand,
  "bash-hook": bashHookCommand,
  // Old top-level names of commands that moved into a group
  "dart-symbol-map": dartSymbolMapRoute,
  proguard: proguardRoute,
  "react-native": reactNativeRoute,
  "wasm-split": wasmSplitCommand,
  "agent-conversations": conversationListCommand,
  attributes: attributeListCommand,
  dashboards: dashboardListCommand,
  dsns: dsnListCommand,
  integrations: integrationListCommand,
  issues: issueListCommand,
  members: memberListCommand,
  orgs: orgListCommand,
  organizations: orgListCommand,
  platforms: platformListCommand,
  projects: projectListCommand,
  replays: replayListCommand,
  releases: releaseListCommand,
  repos: repoListCommand,
  teams: teamListCommand,
  tokens: tokenListCommand,
  logs: logListCommand,
  monitors: monitorListCommand,
  snapshots: snapshotListCommand,
  spans: spanListCommand,
  traces: traceListCommand,
  trials: trialListCommand,
  whoami: whoamiCommand,
});

export const app = buildSentryApp(routes);

registerGraphicsBanner();
setLocalServerLocator(runningDaemonUrl);
