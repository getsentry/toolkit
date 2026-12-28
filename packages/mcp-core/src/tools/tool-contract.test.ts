import { describe, expect, test } from "vitest";
import { z } from "zod";
import { ALL_SCOPES_SET, expandScopes, type Scope } from "../permissions.js";
import { SCOPES } from "../scopes.js";
import tools from "./index.js";
import {
  isCatalogInfrastructureToolName,
  isWrapperToolName,
} from "./surfaces.js";
import type { ToolConfig } from "./types.js";

// Catalog rules that hold across tools. The failure messages are the fix
// instructions.

const catalog: Readonly<Record<string, ToolConfig>> = Object.fromEntries(
  Object.entries(tools).filter(
    ([name]) =>
      !isWrapperToolName(name) && !isCatalogInfrastructureToolName(name),
  ),
);

/** The values of a tool's `action` enum input, if it has one. */
function actionValues(tool: ToolConfig): readonly string[] | undefined {
  let schema: unknown = tool.inputSchema["action"];
  while (
    schema instanceof z.ZodDefault ||
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodNullable
  )
    schema = schema.unwrap();
  return schema instanceof z.ZodEnum
    ? (schema.options as readonly string[])
    : undefined;
}

/** What is wrong with a tool's `undo`, checked against `catalog`. */
function undoProblem(
  tool: ToolConfig,
  catalog: Readonly<Record<string, ToolConfig>>,
): string | undefined {
  if (tool.annotations.readOnlyHint) {
    return tool.undo
      ? "is read-only, so it has nothing to undo: remove `undo`"
      : undefined;
  }
  const { undo } = tool;
  if (!undo) {
    return 'writes without `undo`: name the tool that reverses it, "self", the reversing action per `action` value, or why it is irreversible';
  }
  const actions = actionValues(tool);
  if (actions && !(typeof undo === "object" && "actions" in undo)) {
    return "has an `action` enum: map each action to the action that reverses it in `undo.actions`, or mark the tool irreversible";
  }
  if (typeof undo === "object" && "actions" in undo) {
    if (!actions) return "uses `undo.actions` without an `action` enum input";
    const missing = actions.filter(
      (action) => !actions.includes(undo.actions[action] ?? ""),
    );
    return missing.length > 0
      ? `has no reversing action for ${missing.join(", ")}: add one to the \`action\` enum and \`undo.actions\``
      : undefined;
  }
  if (typeof undo === "object" && "tool" in undo) {
    const reverse = catalog[undo.tool];
    if (!reverse) return `undoes with ${undo.tool}, which is not a tool`;
    if (reverse.deprecated) return `undoes with deprecated ${undo.tool}`;
    if (reverse.experimental && !tool.experimental) {
      return `undoes with ${undo.tool}, which only experimental mode lists`;
    }
  }
  return undefined;
}

describe("tool contract", () => {
  test("every write says how to undo it", () => {
    const problems = Object.entries(catalog).flatMap(([name, tool]) => {
      const problem = undoProblem(tool, catalog);
      return problem ? [`${name} ${problem}`] : [];
    });
    expect(problems).toEqual([]);
  });

  test("an action enum needs a reversing action for each value", () => {
    const tool = {
      ...catalog["update_issue"],
      inputSchema: {
        action: z.enum(["mark_read", "mark_unread", "archive"]),
      },
      undo: {
        actions: {
          mark_read: "mark_unread",
          mark_unread: "mark_read",
          archive: "unarchive",
        },
      },
    } as ToolConfig;
    expect(undoProblem(tool, catalog)).toBe(
      "has no reversing action for archive: add one to the `action` enum and `undo.actions`",
    );
    expect(undoProblem({ ...tool, undo: "self" }, catalog)).toMatch(
      /^has an `action` enum/,
    );
  });

  test("a launched tool asks only for scopes the remote MCP requests", () => {
    // Unreleased scopes stay out of SCOPES until launch (AGENTS.md, "Sentry
    // scopes"), so only experimental tools may need one. Moving a tool out of
    // experimental mode means adding its scopes to SCOPES.
    const requested = Object.keys(SCOPES);
    const granted = new Set<string>([
      ...requested,
      ...expandScopes(
        new Set(
          requested.filter((scope): scope is Scope =>
            ALL_SCOPES_SET.has(scope as Scope),
          ),
        ),
      ),
    ]);
    const problems = Object.entries(catalog).flatMap(([name, tool]) => {
      if (tool.experimental) return [];
      const missing = tool.requiredScopes.filter(
        (scope) => !granted.has(scope),
      );
      return missing.length > 0
        ? [`${name} needs ${missing.join(", ")}, which SCOPES leaves out`]
        : [];
    });
    expect(problems).toEqual([]);
  });
});
