/**
 * Server `instructions` returned from `initialize` (and `server/discover`).
 *
 * Harnesses with tool search, such as Claude Code, load only tool names and
 * these instructions at session start, so this text decides when the model
 * reaches for Sentry tools at all. Every line is steering: it says when to
 * use Sentry or how to route between tools. Leave out product description and
 * anything a tool description already covers once loaded. Claude Code cuts
 * server instructions at 4,096 characters. See docs/mcp/harnesses.md.
 */

export const MAX_SERVER_INSTRUCTIONS_LENGTH = 1_500;

const OVERVIEW =
  "Use Sentry tools for the user's production apps (errors, crashes, issues, traces, slow requests, logs, metrics, replays, profiles, releases, monitors, alerts), their Sentry account, and adding Sentry or error monitoring to an app.";

// Agents plan a setup before they install the SDK, so nothing in the package can
// tell them this. Without it they write errors-only setups with tracing at rate 0.
const SDK_SETUP_RULE =
  "Set up errors, tracing, and logs together unless told otherwise; each has its own included quota.";

const listFormat = new Intl.ListFormat("en", { type: "conjunction" });

const EVENT_SEARCH_TOOL_NAMES = [
  "search_errors",
  "search_logs",
  "search_traces",
  "search_metrics",
  "search_profiles",
  "search_replays",
] as const;

/**
 * Builds the instructions for the tools this server registered. Rules that
 * name a tool are left out when the granted access or constraints did not
 * register it, so the text never points at a tool the client cannot call.
 */
export function buildServerInstructions(
  toolNames: ReadonlySet<string>,
): string | undefined {
  if (toolNames.size === 0) {
    return undefined;
  }

  const rules: string[] = [];
  // A new account has no projects, so every search comes back empty. Without
  // this the agent reports "no errors" instead of offering the setup.
  if (toolNames.has("find_projects")) {
    const existingUser = toolNames.has("search_issues")
      ? " Has projects: offer to review top issues with search_issues."
      : "";
    rules.push(
      `User is new, unsure what to do, or getting empty results: call find_projects. No projects: offer to set up their app.${existingUser}`,
    );
  }
  if (toolNames.has("search_docs") && toolNames.has("search_errors")) {
    const projectSteps = [
      toolNames.has("find_dsns") && "reuse the app's project (find_dsns)",
      toolNames.has("create_project") && "offer to create one (create_project)",
    ].filter(Boolean);
    rules.push(
      `App setup: ${projectSteps.join(" or ") || "ask the user for the project's DSN"}, install the SDK per search_docs, then confirm a test error with search_errors. No code access: give the user the steps.`,
    );
  }
  rules.push(SDK_SETUP_RULE);
  if (toolNames.has("get_sentry_resource")) {
    rules.push(
      "Sentry URL, or issue, event, trace, or replay ID: call get_sentry_resource first.",
    );
  }
  if (toolNames.has("find_organizations")) {
    rules.push(
      "Don't look up the org first; tools default to the user's only org. If a tool asks for one, call find_organizations. `org/project` means org and project slugs.",
    );
  }
  const eventSearchTools = EVENT_SEARCH_TOOL_NAMES.filter((name) =>
    toolNames.has(name),
  );
  const eventSearchRule = `${listFormat.format(eventSearchTools)} find events, counts, and aggregates.`;
  if (toolNames.has("search_issues")) {
    rules.push(
      eventSearchTools.length > 0
        ? `search_issues finds grouped problems ("what's broken"); ${eventSearchRule}`
        : `search_issues finds grouped problems ("what's broken").`,
    );
  } else if (eventSearchTools.length > 0) {
    rules.push(eventSearchRule);
  }
  if (toolNames.has("find_inbox_items")) {
    rules.push(
      "For what needs the user's attention or what to work on next in Sentry, start with find_inbox_items: their assignments, mentions, and Seer pull requests ready for review.",
    );
  }
  if (
    toolNames.has("search_sentry_tools") &&
    toolNames.has("execute_sentry_tool")
  ) {
    rules.push(
      "For a Sentry task no listed tool covers, find the tool with search_sentry_tools and run it with execute_sentry_tool.",
    );
  }

  return [OVERVIEW, ...rules.map((rule) => `- ${rule}`)].join("\n");
}
