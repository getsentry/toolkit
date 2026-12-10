/**
 * Markdown rendering helpers shared by the docs and skill generators.
 */
import type { SchemaFieldInfo } from "../src/lib/formatters/output.js";
import type { CommandInfo, PositionalInfo } from "../src/lib/introspect.js";

/** Render structured command examples in the same form for docs and skills. */
export function formatCommandExamples(examples: readonly string[]): string {
  if (examples.length === 0) {
    return "";
  }
  return ["**Examples:**", "", "```bash", examples.join("\n\n"), "```"].join(
    "\n",
  );
}

/**
 * Describe a destructive command's risk, or return "" for other commands.
 *
 * Driven by the `destructive` command metadata, so the docs and skill
 * references flag the same commands as the agent Safety Rules.
 */
export function formatDestructiveNotice(
  cmd: Pick<CommandInfo, "destructive" | "flags">,
): string {
  if (!cmd.destructive) {
    return "";
  }
  const notice =
    "This command deletes data or makes changes that can't easily be undone.";
  const canDryRun = cmd.flags.some((f) => f.name === "dry-run" && !f.hidden);
  return canDryRun
    ? `${notice} Use \`--dry-run\` to preview the changes first.`
    : notice;
}

/** Format canonical positional syntax as a Markdown argument table. */
export function formatCommandArguments(
  positionals: readonly PositionalInfo[],
): string {
  if (positionals.length === 0) {
    return "";
  }
  const lines = [
    "**Arguments:**",
    "",
    "| Argument | Description |",
    "|----------|-------------|",
  ];
  for (const positional of positionals) {
    const value = `<${positional.placeholder}${positional.variadic ? "..." : ""}>`;
    const syntax =
      positional.syntax ?? (positional.optional ? `[${value}]` : value);
    const brief = positional.brief.replace(/</g, "&lt;").replace(/>/g, "&gt;");
    lines.push(`| \`${syntax}\` | ${brief} |`);
  }
  return lines.join("\n");
}

/** Table rows for `fields`, with the item fields of arrays as `name[].field`. */
function jsonFieldRows(
  fields: readonly SchemaFieldInfo[],
  prefix = "",
): string[] {
  return fields.flatMap((field) => {
    const name = `${prefix}${field.name}`;
    // Escape pipe characters to avoid breaking the markdown table structure
    const type = field.type.replaceAll("|", "\\|");
    const description = (field.description ?? "").replaceAll("|", "\\|");
    return [
      `| \`${name}\` | ${type} | ${description} |`,
      ...jsonFieldRows(field.items ?? [], `${name}[].`),
    ];
  });
}

/**
 * Format a command's JSON output fields as a Markdown table. Item fields of
 * arrays get their own rows, such as `activity[].type`.
 */
export function formatJsonFields(fields: readonly SchemaFieldInfo[]): string {
  const lines = [
    "**JSON Fields** (use `--json --fields` to select specific fields):",
    "",
  ];
  if (fields.some((field) => field.items)) {
    lines.push(
      "`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.",
      "",
    );
  }
  lines.push(
    "| Field | Type | Description |",
    "|-------|------|-------------|",
    ...jsonFieldRows(fields),
  );
  return lines.join("\n");
}
