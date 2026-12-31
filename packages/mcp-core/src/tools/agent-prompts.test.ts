import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

// The Claude Code plugin prompts name tools in prose, and Claude Code only lets
// the agent call the tools in `allowedTools`, which is generated. So a tool that
// is renamed or removed leaves the prose pointing at one the agent can't call.
// This checks only the names, not the wording.

const PLUGINS_DIR = path.resolve(import.meta.dirname, "../../../../plugins");

/** Names in the prompts that are fields, not tools. */
const FIELDS = new Set(["image_file_name"]);
const SNAKE_CASE_CODE = /`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)[`(]/g;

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

/** The snake_case names in backticks, which are tools unless in `FIELDS`. */
function mentionedTools(body: string): string[] {
  const names = [...body.matchAll(SNAKE_CASE_CODE)].map(
    ([, name = ""]) => name,
  );
  return [...new Set(names)].filter((name) => !FIELDS.has(name));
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
        "fix these tool names in both plugin prompts, or list a field in FIELDS",
      ).toEqual([]);
    });
  },
);
