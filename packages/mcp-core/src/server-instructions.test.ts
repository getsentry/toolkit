import { describe, expect, it } from "vitest";
import {
  MAX_SERVER_INSTRUCTIONS_LENGTH,
  buildServerInstructions,
} from "./server-instructions";

describe("buildServerInstructions", () => {
  it("omits instructions when no tools are registered", () => {
    expect(buildServerInstructions(new Set())).toBeUndefined();
  });

  it("names only registered tools", () => {
    const instructions = buildServerInstructions(
      new Set(["search_docs", "get_doc"]),
    );

    expect(instructions).not.toContain("get_sentry_resource");
    expect(instructions).not.toContain("find_organizations");
    expect(instructions).not.toContain("search_issues");
    expect(instructions).not.toContain("search_sentry_tools");
  });

  it("says what a Sentry SDK setup includes", () => {
    expect(buildServerInstructions(new Set(["search_docs"]))).toContain(
      "Set up errors, tracing, and logs together",
    );
  });

  it("lists event search tools without search_issues", () => {
    expect(
      buildServerInstructions(new Set(["search_logs", "search_traces"])),
    ).toContain(
      "- search_logs and search_traces find events, counts, and aggregates.",
    );
  });

  it("offers setup to a user without projects", () => {
    const instructions = buildServerInstructions(new Set(["find_projects"]));

    expect(instructions).toContain("No projects: offer to set up their app.");
    expect(instructions).not.toContain("search_issues");
  });

  it("offers to create a project only when the session can", () => {
    const readOnlyTools = ["search_docs", "search_errors"];

    const readOnly = buildServerInstructions(new Set(readOnlyTools));
    expect(readOnly).toContain(
      "- App setup: ask the user for the project's DSN, install the SDK",
    );
    expect(readOnly).not.toContain("create_project");
    expect(
      buildServerInstructions(
        new Set([...readOnlyTools, "find_dsns", "create_project"]),
      ),
    ).toContain(
      "- App setup: reuse the app's project (find_dsns) or offer to create one (create_project), install the SDK",
    );
  });

  it("points at the inbox only when find_inbox_items is registered", () => {
    expect(buildServerInstructions(new Set(["search_issues"]))).not.toContain(
      "find_inbox_items",
    );
    expect(
      buildServerInstructions(new Set(["search_issues", "find_inbox_items"])),
    ).toContain(
      "- For what needs the user's attention or what to work on next in Sentry, start with find_inbox_items",
    );
  });

  it("skips the catalog gateway rule unless both gateway tools are registered", () => {
    expect(
      buildServerInstructions(new Set(["search_sentry_tools"])),
    ).not.toContain("search_sentry_tools");
  });

  it("points at the catalog gateway when it is registered", () => {
    const instructions = buildServerInstructions(
      new Set([
        "get_sentry_resource",
        "find_organizations",
        "search_issues",
        "search_errors",
        "search_logs",
        "search_traces",
        "search_metrics",
        "search_profiles",
        "search_replays",
        "find_inbox_items",
        "search_sentry_tools",
        "execute_sentry_tool",
      ]),
    );

    expect(instructions).toContain(
      "find the tool with search_sentry_tools and run it with execute_sentry_tool",
    );
    expect(instructions?.length).toBeLessThanOrEqual(
      MAX_SERVER_INSTRUCTIONS_LENGTH,
    );
  });
});
