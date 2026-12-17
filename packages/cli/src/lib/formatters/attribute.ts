/**
 * Attribute-specific formatters
 *
 * Provides formatting utilities for displaying Sentry attributes in the CLI.
 */

import { inlineCode, tableCell, text } from "@sentry/toolkit-core/markdown";
import type {
  AttributeContextDeleteOutput,
  AttributeContextSaveOutput,
  AttributeContextTargetOutput,
  AttributeListItem,
  AttributeViewOutput,
} from "../../output-schemas/attribute.js";
import type {
  TraceItemAttributeContext,
  TraceItemAttributeDefinition,
} from "../api/traces.js";
import type { AttributeView } from "../attribute-details.js";
import { buildAttributeKey } from "../attribute-search.js";
import { datasetDisplayName, datasetsLabel } from "../datasets.js";
import type { ListResult } from "../org-list.js";
import { mdKvTable, mdRow, mdTableHeader, renderMarkdown } from "./markdown.js";
import { type Column, formatTable } from "./table.js";
import { formatRelativeTime } from "./time-utils.js";

/** Flatten an API attribute definition into an {@link AttributeListItem}. */
export function toAttributeListItem(
  attribute: TraceItemAttributeDefinition,
): AttributeListItem {
  const item: AttributeListItem = {
    key: attribute.key,
    name: attribute.name,
    type: attribute.attributeType,
    source: attribute.attributeSource.source_type,
  };
  if (attribute.secondaryAliases?.length) {
    item.aliases = attribute.secondaryAliases;
  }
  if (attribute.context) {
    item.context = attribute.context;
  }
  return item;
}

/** Max example values shown per row in human output. */
const MAX_EXAMPLES = 3;

/**
 * One-line description for human output: a deprecation note (with the
 * replacement key, when known) followed by the brief.
 * @internal Exported for testing
 */
export function describeAttribute(context: TraceItemAttributeContext): string {
  const parts: string[] = [];
  if (context.isDeprecated) {
    parts.push(
      context.replacementAttribute
        ? `Deprecated, use ${context.replacementAttribute}.`
        : "Deprecated.",
    );
  }
  if (context.brief) {
    parts.push(context.brief);
  }
  return parts.join(" ");
}

const KEY_COLUMNS: Column<AttributeListItem>[] = [
  {
    // The exact key, not the display name: custom non-string attributes only
    // work in --query/--fields in their typed form, e.g. tags[cart.total,number].
    header: "KEY",
    value: (item) => tableCell(item.key),
    minWidth: 24,
  },
  { header: "TYPE", value: (item) => item.type, minWidth: 7 },
  { header: "SOURCE", value: (item) => item.source, minWidth: 6 },
];

const ALIASES_COLUMN: Column<AttributeListItem> = {
  header: "ALIASES",
  value: (item) => tableCell(item.aliases?.join(", ") ?? ""),
};

const COLUMNS: Column<AttributeListItem>[] = [...KEY_COLUMNS, ALIASES_COLUMN];

/** Columns used when attributes carry context: aliases move after the metadata. */
const CONTEXT_COLUMNS: Column<AttributeListItem>[] = [
  ...KEY_COLUMNS,
  {
    header: "DESCRIPTION",
    value: (item) =>
      tableCell(item.context ? describeAttribute(item.context) : ""),
    minWidth: 20,
  },
  {
    header: "EXAMPLES",
    value: (item) =>
      tableCell(
        (item.context?.examples ?? [])
          .slice(0, MAX_EXAMPLES)
          .map(String)
          .join(", "),
      ),
    truncate: true,
  },
  ALIASES_COLUMN,
];

/** Render a page of attribute keys as a table. */
export function formatAttributeList(
  result: ListResult<AttributeListItem>,
): string {
  if (result.items.length === 0) {
    return "No attributes found.";
  }
  const withContext = result.items.some((item) => item.context !== undefined);
  const table = formatTable(
    result.items,
    withContext ? CONTEXT_COLUMNS : COLUMNS,
  );
  return result.header ? `${result.header}\n\n${table}` : table;
}

/** Flatten an {@link AttributeView} into `attribute view` output. */
export function toAttributeViewOutput(
  view: AttributeView,
  target: { org: string; project: string; url?: string | undefined },
): AttributeViewOutput {
  const { attribute } = view;
  const output: AttributeViewOutput = {
    name: attribute.name,
    key:
      view.details === "basic"
        ? view.attribute.key
        : // Prefer the typed key that was looked up: Sentry also types logs'
          // non-string `message.parameter.N` and custom attributes that share a
          // Sentry alias's name, which the name, type, and source can't tell.
          (view.key ??
          buildAttributeKey(
            attribute.name,
            attribute.attributeType,
            attribute.attributeSource.source_type,
          )),
    type: attribute.attributeType,
    source: attribute.attributeSource.source_type,
    datasets: attribute.datasets,
    details: view.details,
    org: target.org,
    project: target.project,
  };
  if (attribute.context) {
    output.context = attribute.context;
  }
  if (view.details === "basic") {
    if (view.attribute.secondaryAliases?.length) {
      output.aliases = view.attribute.secondaryAliases;
    }
    return output;
  }
  output.stats = view.attribute.stats;
  output.lastSeen = view.attribute.lastSeen;
  if (view.attribute.changelog?.length) {
    output.changelog = view.attribute.changelog;
  }
  if (target.url) {
    output.url = target.url;
  }
  return output;
}

/** Render `attribute view` output: summary, stats, notes, and changelog. */
export function formatAttributeDetails(output: AttributeViewOutput): string {
  const { context } = output;
  const rows: [string, string][] = [
    ["Type", output.type],
    ["Source", output.source],
  ];
  if (output.key !== output.name) {
    rows.push(["Key", inlineCode(output.key)]);
  }
  if (output.aliases?.length) {
    rows.push(["Aliases", output.aliases.map(inlineCode).join(", ")]);
  }
  rows.push(["Datasets", output.datasets.join(", ") || "—"]);
  if (output.details === "full") {
    rows.push(["Last seen", formatRelativeTime(output.lastSeen ?? undefined)]);
  }
  const description = context ? describeAttribute(context) : "";
  if (description) {
    rows.push(["Description", text(description)]);
  }
  if (context?.unit) {
    rows.push(["Unit", context.unit]);
  }
  if (context?.examples?.length) {
    rows.push([
      "Examples",
      text(context.examples.slice(0, MAX_EXAMPLES).map(String).join(", ")),
    ]);
  }
  if (context?.isInOtel) {
    rows.push(["OpenTelemetry", "Yes"]);
  }

  const lines = [`## ${text(output.name)}`, "", mdKvTable(rows)];
  const stats = Object.entries(output.stats ?? {});
  if (stats.length > 0) {
    lines.push("", "### Stats", "");
    lines.push(
      mdTableHeader([
        "Dataset",
        "Last seen",
        "Cardinality:",
        "Modified by Relay:",
      ]).trimEnd(),
    );
    for (const [dataset, stat] of stats) {
      lines.push(
        mdRow([
          tableCell(dataset),
          formatRelativeTime(stat.lastSeen ?? undefined),
          stat.cardinality == null ? "—" : `≈${stat.cardinality}`,
          stat.modifiedCount == null ? "—" : String(stat.modifiedCount),
        ]).trimEnd(),
      );
    }
  }
  if (context?.details?.length) {
    lines.push("", "### Notes", "");
    lines.push(...context.details.map((note) => `- ${text(note)}`));
  }
  if (output.changelog?.length) {
    lines.push("", "### Changelog", "");
    for (const entry of output.changelog) {
      const prs = entry.prs?.length
        ? ` (${entry.prs.map((pr) => `#${pr}`).join(", ")})`
        : "";
      lines.push(
        `- ${inlineCode(entry.version)}${entry.description ? ` ${text(entry.description)}` : ""}${prs}`,
      );
    }
  }
  return renderMarkdown(lines.join("\n"));
}

/** `my-org/web`, or `my-org (all projects)` for organization-wide context. */
export function contextScopeLabel(target: {
  readonly org: string;
  readonly project: string | null | undefined;
}): string {
  return target.project
    ? `${target.org}/${target.project}`
    : `${target.org} (all projects)`;
}

/** `` `cart.total` (number) in **my-org/web** ``, or `in **my-org (all projects)**`. */
function describeContextTarget(output: AttributeContextTargetOutput): string {
  return `${inlineCode(output.attribute)} (${output.type}) in **${text(contextScopeLabel(output))}**`;
}

/** One dataset's context as a table titled with the dataset. */
function contextTable(
  context: AttributeContextDeleteOutput["contexts"][number],
): string {
  return mdKvTable(
    [
      ["Brief", text(context.brief ?? "")],
      [
        "Details",
        context.additionalContext ? text(context.additionalContext) : "—",
      ],
      [
        "Examples",
        context.examples.length > 0 ? text(context.examples.join(", ")) : "—",
      ],
    ],
    text(datasetDisplayName(context.dataset ?? "")),
  );
}

/** Render `attribute context brief`, `details`, and `examples` output: the context in each dataset after saving. */
export function formatAttributeContextSaved(
  output: AttributeContextSaveOutput,
): string {
  return renderMarkdown(
    [
      `Saved context for ${describeContextTarget(output)}.`,
      ...output.contexts.map(contextTable),
    ].join("\n\n"),
  );
}

/** Render `attribute context delete` output. */
export function formatAttributeContextDeleted(
  output: AttributeContextDeleteOutput,
): string {
  const target = describeContextTarget(output);
  if (output.datasets.length === 0) {
    return renderMarkdown(`${target} has no context of its own to delete.`);
  }
  if (!(output.dryRun || output.deleted)) {
    return "Cancelled.";
  }
  const datasets = text(datasetsLabel(output.datasets));
  if (output.deleted) {
    return renderMarkdown(
      `Deleted the context for ${target} from ${datasets}.`,
    );
  }
  // A dry run lists what it would delete; the tables name the datasets. An
  // attribute that wasn't stored lately has no context to list.
  if (output.contexts.length === 0) {
    return renderMarkdown(
      `Would delete the context for ${target} from ${datasets}. (dry run)`,
    );
  }
  return renderMarkdown(
    [
      `Would delete the following context for ${target}. (dry run)`,
      ...output.contexts.map(contextTable),
    ].join("\n\n"),
  );
}
