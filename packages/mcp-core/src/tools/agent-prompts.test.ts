import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import tools from "./index.js";
import type { ToolConfig } from "./types.js";

// The Claude Code plugin prompts name tools in prose, and Claude Code only lets
// the agent call the tools in `allowedTools`, which is generated. So a tool that
// is renamed or removed leaves the prose pointing at one the agent can't call.
// These tests check only the names, not the wording.

const PLUGINS_DIR = path.resolve(import.meta.dirname, "../../../../plugins");

const toolList: readonly ToolConfig[] = Object.values(tools);
const TOOL_VERBS = new Set(toolList.map(({ name }) => name.split("_")[0]));

function readPrompt(plugin: string) {
  const file = path.join(PLUGINS_DIR, plugin, "agents/sentry-mcp.md");
  const [, frontmatter = "", ...rest] = readFileSync(file, "utf8").split(
    /^---$/m,
  );
  const { allowedTools = [] } = parseYaml(frontmatter) as {
    allowedTools?: string[];
  };
  return { allowedTools, body: rest.join("---") };
}

/**
 * The names in backticks that read as a tool: snake_case that starts with a
 * verb some tool uses. That catches a tool's old name after a rename.
 */
function mentionedTools(body: string): string[] {
  const names = [...body.matchAll(/`([a-z]+(?:_[a-z0-9]+)+)[`(]/g)].map(
    ([, name = ""]) => name,
  );
  return [...new Set(names)].filter((name) =>
    TOOL_VERBS.has(name.split("_")[0] ?? ""),
  );
}

describe.each(["sentry-mcp", "sentry-mcp-experimental"])(
  "%s agent prompt",
  (plugin) => {
    it("names only tools the agent can call", () => {
      const { allowedTools, body } = readPrompt(plugin);
      const mentioned = mentionedTools(body);

      // Without these, a change to the file's layout would pass unnoticed.
      expect(allowedTools).not.toEqual([]);
      expect(mentioned).not.toEqual([]);
      expect(
        mentioned.filter((name) => !allowedTools.includes(name)),
        "rename or remove these tools in both plugin prompts",
      ).toEqual([]);
    });
  },
);
