/**
 * The top-level routes of the `sentry` CLI, in the order help lists them.
 *
 * Each entry says how to load the command or route map that implements it,
 * and whether help hides it. Loading this module loads no command: entries
 * only hold `import()` loaders, which the bundler splits into chunks. The
 * briefs of the visible routes live in `src/top-level-briefs.ts`, which the
 * commands import without pulling in these loaders.
 *
 * `sentry`, `sentry help` and `sentry --help` print the top-level help
 * without loading every command (see `src/root-help-routes.ts`). What else
 * they show (subcommands, usage lines) derives from code, so
 * `script/generate-top-level-routes.ts` generates it.
 *
 * `src/app.ts` builds the full route tree from the same modules, in the same
 * order. `test/lib/command-manifest.test.ts` fails when they disagree.
 */

import type { SentryRoutes } from "./app-root.js";
import type { TopLevelCommand } from "./lib/command-vocabulary.js";

/** Loads the command or route map of a top-level route. */
export type RouteLoader = () => Promise<SentryRoutes[string]>;

/**
 * A top-level route. `hidden` leaves it out of help: plural aliases,
 * shortcuts, and old names. `kind` says whether a visible one is a group or
 * a command.
 */
export type ManifestEntry = {
  readonly hidden?: true;
  readonly kind?: "group" | "command";
  readonly load: RouteLoader;
};

type RouteMapTarget = Extract<SentryRoutes[string], { getAllEntries: unknown }>;
type CommandTarget = Exclude<SentryRoutes[string], RouteMapTarget>;

/** Load the export `name` of the module `load` imports. */
function loader<N extends string>(
  load: () => Promise<Record<N, SentryRoutes[string]>>,
  name: N,
): RouteLoader {
  return () => load().then((module) => module[name]);
}

/** A noun group help lists, implemented by the route map `name` of a module. */
function group<N extends string>(
  load: () => Promise<Record<N, RouteMapTarget>>,
  name: N,
): ManifestEntry & { readonly kind: "group" } {
  return { kind: "group", load: loader(load, name) };
}

/**
 * A command help lists at the top level, implemented by the export `name` of
 * a module. Only `TOP_LEVEL_COMMANDS` may use it, see `TopLevelShape`.
 */
function command<N extends string>(
  load: () => Promise<Record<N, CommandTarget>>,
  name: N,
): ManifestEntry & { readonly kind: "command" } {
  return { kind: "command", load: loader(load, name) };
}

/** A route help hides, implemented by the export `name` of a module. */
function hidden<N extends string>(
  load: () => Promise<Record<N, SentryRoutes[string]>>,
  name: N,
): ManifestEntry {
  return { hidden: true, load: loader(load, name) };
}

/**
 * Fails to compile when a visible top-level command is missing from
 * `TOP_LEVEL_COMMANDS` (`src/lib/command-vocabulary.ts`): commands go under a
 * noun group, `sentry <noun> <verb>`.
 */
type TopLevelShape<M> = {
  readonly [K in keyof M]: M[K] extends { readonly kind: "command" }
    ? K extends TopLevelCommand
      ? M[K]
      : "Put this command under a noun group, as `<noun> <verb>`, and add a hidden top-level alias if it needs one"
    : M[K];
};

const MANIFEST = {
  help: command(() => import("./commands/help.js"), "helpCommand"),
  alert: group(() => import("./commands/alert/index.js"), "alertRoute"),
  attribute: group(
    () => import("./commands/attribute/index.js"),
    "attributeRoute",
  ),
  auth: group(() => import("./commands/auth/index.js"), "authRoute"),
  build: group(() => import("./commands/build/index.js"), "buildRoute"),
  cli: group(() => import("./commands/cli/index.js"), "cliRoute"),
  "code-mapping": group(
    () => import("./commands/code-mapping/index.js"),
    "codeMappingRoute",
  ),
  "code-mappings": hidden(
    () => import("./commands/code-mapping/index.js"),
    "codeMappingRoute",
  ),
  "agent-conversation": group(
    () => import("./commands/agent-conversation/index.js"),
    "conversationRoute",
  ),
  "debug-file": group(
    () => import("./commands/debug-file/index.js"),
    "debugFileRoute",
  ),
  "debug-files": hidden(
    () => import("./commands/debug-file/index.js"),
    "debugFileRoute",
  ),
  dashboard: group(
    () => import("./commands/dashboard/index.js"),
    "dashboardRoute",
  ),
  docs: group(() => import("./commands/docs/index.js"), "docsRoute"),
  dsn: group(() => import("./commands/dsn/index.js"), "dsnRoute"),
  member: group(() => import("./commands/member/index.js"), "memberRoute"),
  org: group(() => import("./commands/org/index.js"), "orgRoute"),
  platform: group(
    () => import("./commands/platform/index.js"),
    "platformRoute",
  ),
  project: group(() => import("./commands/project/index.js"), "projectRoute"),
  replay: group(() => import("./commands/replay/index.js"), "replayRoute"),
  release: group(() => import("./commands/release/index.js"), "releaseRoute"),
  repo: group(() => import("./commands/repo/index.js"), "repoRoute"),
  team: group(() => import("./commands/team/index.js"), "teamRoute"),
  token: group(() => import("./commands/token/index.js"), "tokenRoute"),
  integration: group(
    () => import("./commands/integration/index.js"),
    "integrationRoute",
  ),
  issue: group(() => import("./commands/issue/index.js"), "issueRoute"),
  event: group(() => import("./commands/event/index.js"), "eventRoute"),
  events: hidden(() => import("./commands/event/list.js"), "listCommand"),
  feedback: group(
    () => import("./commands/feedback/index.js"),
    "feedbackRoute",
  ),
  games: hidden(() => import("./commands/games/index.js"), "gamesRoute"),
  log: group(() => import("./commands/log/index.js"), "logRoute"),
  metric: group(() => import("./commands/metric/index.js"), "metricRoute"),
  mcp: command(() => import("./commands/mcp.js"), "mcpCommand"),
  monitor: group(() => import("./commands/monitor/index.js"), "monitorRoute"),
  snapshot: group(
    () => import("./commands/snapshot/index.js"),
    "snapshotRoute",
  ),
  sourcemap: group(
    () => import("./commands/sourcemap/index.js"),
    "sourcemapRoute",
  ),
  sourcemaps: hidden(
    () => import("./commands/sourcemap/index.js"),
    "sourcemapRoute",
  ),
  span: group(() => import("./commands/span/index.js"), "spanRoute"),
  status: group(() => import("./commands/status/index.js"), "statusRoute"),
  trace: group(() => import("./commands/trace/index.js"), "traceRoute"),
  trial: group(() => import("./commands/trial/index.js"), "trialRoute"),
  init: command(() => import("./commands/init.js"), "initCommand"),
  wizard: command(() => import("./commands/wizard.js"), "wizardCommand"),
  info: command(() => import("./commands/info.js"), "infoCommand"),
  local: group(() => import("./commands/local/index.js"), "localRoute"),
  api: command(() => import("./commands/api.js"), "apiCommand"),
  schema: command(() => import("./commands/schema.js"), "schemaCommand"),
  // Backward-compat aliases for old sentry-cli
  "send-event": hidden(
    () => import("./commands/send-event.js"),
    "sendEventCommand",
  ),
  "send-envelope": hidden(
    () => import("./commands/send-envelope.js"),
    "sendEnvelopeCommand",
  ),
  "bash-hook": hidden(
    () => import("./commands/bash-hook.js"),
    "bashHookCommand",
  ),
  // Old top-level names of commands that moved into a group. Build tooling
  // still calls them, such as the React Native SDK's Xcode and Gradle scripts.
  "dart-symbol-map": hidden(
    () => import("./commands/debug-file/dart-symbol-map/index.js"),
    "dartSymbolMapRoute",
  ),
  proguard: hidden(
    () => import("./commands/debug-file/proguard/index.js"),
    "proguardRoute",
  ),
  "react-native": hidden(
    () => import("./commands/sourcemap/react-native/index.js"),
    "reactNativeRoute",
  ),
  "wasm-split": hidden(
    () => import("./commands/debug-file/wasm/split.js"),
    "wasmSplitCommand",
  ),
  explore: hidden(() => import("./commands/explore.js"), "exploreCommand"),
  "agent-conversations": hidden(
    () => import("./commands/agent-conversation/list.js"),
    "listCommand",
  ),
  attributes: hidden(
    () => import("./commands/attribute/list.js"),
    "listCommand",
  ),
  dashboards: hidden(
    () => import("./commands/dashboard/list.js"),
    "listCommand",
  ),
  dsns: hidden(() => import("./commands/dsn/list.js"), "listCommand"),
  integrations: hidden(
    () => import("./commands/integration/list.js"),
    "listCommand",
  ),
  issues: hidden(() => import("./commands/issue/list.js"), "listCommand"),
  members: hidden(() => import("./commands/member/list.js"), "listCommand"),
  orgs: hidden(() => import("./commands/org/list.js"), "listCommand"),
  organizations: hidden(() => import("./commands/org/list.js"), "listCommand"),
  platforms: hidden(() => import("./commands/platform/list.js"), "listCommand"),
  projects: hidden(() => import("./commands/project/list.js"), "listCommand"),
  replays: hidden(() => import("./commands/replay/list.js"), "listCommand"),
  releases: hidden(() => import("./commands/release/list.js"), "listCommand"),
  repos: hidden(() => import("./commands/repo/list.js"), "listCommand"),
  teams: hidden(() => import("./commands/team/list.js"), "listCommand"),
  tokens: hidden(() => import("./commands/token/list.js"), "listCommand"),
  logs: hidden(() => import("./commands/log/list.js"), "listCommand"),
  monitors: hidden(() => import("./commands/monitor/list.js"), "listCommand"),
  snapshots: hidden(() => import("./commands/snapshot/list.js"), "listCommand"),
  spans: hidden(() => import("./commands/span/list.js"), "listCommand"),
  traces: hidden(() => import("./commands/trace/list.js"), "listCommand"),
  trials: hidden(() => import("./commands/trial/list.js"), "listCommand"),
  whoami: hidden(() => import("./commands/auth/whoami.js"), "whoamiCommand"),
};

/** Every top-level route of the `sentry` CLI, by name. */
export const COMMAND_MANIFEST: Readonly<Record<string, ManifestEntry>> =
  MANIFEST satisfies TopLevelShape<typeof MANIFEST>;
