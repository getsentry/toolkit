import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import tools from "./index.js";
import type { ToolConfig } from "./types.js";

// The Claude Code plugin agent prompts describe the tools in prose, so they
// drift when a tool changes. These checks compare the prose with the tools.
// The failure messages are the fix instructions.

const PLUGINS_DIR = path.resolve(import.meta.dirname, "../../../../plugins");
const PROMPTS = ["sentry-mcp", "sentry-mcp-experimental"].map((plugin) => {
  const file = path.join(PLUGINS_DIR, plugin, "agents/sentry-mcp.md");
  const [, frontmatter = "", ...rest] = readFileSync(file, "utf8").split(
    /^---$/m,
  );
  const { allowedTools = [] } = parseYaml(frontmatter) as {
    allowedTools?: string[];
  };
  return { plugin, allowedTools, body: rest.join("---") };
});

const toolList: readonly ToolConfig[] = Object.values(tools);
const toolNames = new Set(toolList.map(({ name }) => name));

/** Splits a tool name into its verb and the resource it acts on. */
function splitToolName(name: string) {
  const [verb = "", ...resource] = name.split("_");
  return { verb, resource: resource.join("_") };
}

// `list` covers retired tools, such as list_issues, that became find_ tools.
const toolVerbs = new Set([
  "list",
  ...toolList.map(({ name }) => splitToolName(name).verb),
]);
const toolResources = new Set(
  toolList.map(({ name }) => splitToolName(name).resource),
);

/**
 * The backticked names the prose uses as tools: a registered tool, a call such
 * as `name(`, or a tool verb with a resource some tool acts on, such as
 * list_issues. Other snake_case names, such as `link_type` or `search_query`,
 * are parameters or fields.
 */
function mentionedToolNames(body: string): string[] {
  const names = [
    ...body.matchAll(/`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(`|\()/g),
  ].flatMap(([, name = "", end]) => {
    const { verb, resource } = splitToolName(name);
    return toolNames.has(name) ||
      end === "(" ||
      (toolVerbs.has(verb) && toolResources.has(resource))
      ? [name]
      : [];
  });
  return [...new Set(names)];
}

/** Search tools whose `query` param says it runs as written. */
const runAsWritten = toolList
  .filter(({ name, inputSchema }) => {
    const description = inputSchema["query"]?.description ?? "";
    return name.startsWith("search_") && /\brun as written\b/.test(description);
  })
  .map(({ name }) => name);

/** The prompt's bullets about the `query` of the run-as-written search tools. */
function searchQueryBullets(body: string): string[] {
  return body
    .split("\n")
    .filter(
      (line) =>
        line.startsWith("- ") &&
        line.includes("`query`") &&
        runAsWritten.some((name) => line.includes(`\`${name}\``)),
    );
}

// Promises that the query changes before it runs: natural-language input, or
// an agent that repairs, translates, corrects or rewrites it first.
const QUERY_REPAIR =
  /natural[- ]language|\b(?:repair|translat|correct|rewrit|fix)\w*\b[^.;]*\bbefore (?:running|it runs|the search runs)/i;

test("search_issues says its query runs as written", () => {
  expect(
    runAsWritten,
    "search_issues' query description no longer says 'run as written': update the agent prompt checks",
  ).toContain("search_issues");
});

describe.each(PROMPTS)("$plugin agent prompt", ({ allowedTools, body }) => {
  test("has a body and allowed tools", () => {
    expect(
      body.trim(),
      "the prompt has no body after its frontmatter",
    ).not.toBe("");
    expect(allowedTools, "the frontmatter has no allowedTools").not.toEqual([]);
  });

  test("names only tools that exist", () => {
    const allowed = new Set(allowedTools);
    const unknown = mentionedToolNames(body).filter(
      (name) => !allowed.has(name),
    );
    expect(
      unknown,
      "names a tool missing from this plugin's allowedTools: rename or remove it in both plugin prompts",
    ).toEqual([]);
  });

  test("says the search tools run the query as written", () => {
    const bullets = searchQueryBullets(body);
    expect(
      bullets.length,
      "no bullet describes the search tools' `query`",
    ).toBeGreaterThan(0);
    expect(
      bullets.filter((line) => !line.includes("as written")),
      "say the search tools run `query` as written",
    ).toEqual([]);
    expect(
      bullets.flatMap((line) => line.match(QUERY_REPAIR) ?? []),
      "the search tools run `query` as written: don't promise natural language or repair before it runs",
    ).toEqual([]);
  });
});
