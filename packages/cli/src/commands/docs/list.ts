import type { SentryContext } from "../../context.js";
import { DocsListOutputSchema } from "../../generated/output-schemas/docs.js";
import { validateLimit } from "../../lib/arg-parsing.js";
import { buildCommand } from "../../lib/command.js";
import { parseText, textParser } from "../../lib/completion-target.js";
import { type DocsListResponse, listDocs } from "../../lib/docs-service.js";
import { ValidationError } from "../../lib/errors.js";
import { muted } from "../../lib/formatters/colors.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { formatTable } from "../../lib/formatters/table.js";
import { joinTextWords, textPositional } from "../../lib/text-positional.js";

type ListFlags = {
  readonly fields?: string[];
  readonly json: boolean;
  readonly limit: number;
  readonly regexp?: readonly string[];
};

function parseLimit(value: string): number {
  return validateLimit(value, 1, 20);
}

function formatListHuman(data: DocsListResponse): string {
  if (data.results.length === 0) {
    return muted("No documentation pages match that search.");
  }
  return formatTable(data.results, [
    { header: "TITLE", value: (result) => result.title, truncate: true },
    {
      header: "DESCRIPTION",
      value: (result) => result.description ?? "",
      truncate: true,
    },
    { header: "URL", value: (result) => result.url, truncate: true },
  ]);
}

export const listCommand = buildCommand({
  auth: false,
  docs: {
    brief: "Find Sentry documentation pages by keyword",
    fullDescription:
      "Search the Sentry documentation index without synthesizing an answer. Returns ranked page titles, descriptions, and URLs. The search runs on this machine and needs no login.\n\n" +
      "`-e` keeps pages whose title or URL path matches a regular expression, ignoring case. Repeat it to match any of several patterns.",
    examples: [
      {
        description: "Search the documentation index",
        run: 'docs list "source maps"',
      },
      {
        description: "Limit the number of results",
        run: 'docs list "session replay privacy" --limit 5',
      },
      {
        description: "Match URL paths with a regular expression",
        run: "docs list -e '/python/integrations/(django|flask)$'",
      },
      {
        description: "Output as JSON",
        run: 'docs list "source maps" --json',
      },
    ],
  },
  output: { human: formatListHuman, schema: DocsListOutputSchema },
  parameters: {
    flags: {
      regexp: {
        kind: "parsed",
        parse: parseText,
        variadic: true,
        optional: true,
        brief:
          "Only pages whose title or URL path matches this regular expression (repeatable)",
        placeholder: "pattern",
      },
      limit: {
        kind: "parsed",
        parse: textParser(parseLimit),
        brief: "Maximum matches to return (1-20)",
        default: "8",
      },
    },
    aliases: { e: "regexp", n: "limit" },
    positional: textPositional({
      placeholder: "keywords",
      brief: "Documentation keywords",
    }),
  },
  async *func(this: SentryContext, flags: ListFlags, ...parts: string[]) {
    const query = joinTextWords(parts);
    if (!query && !flags.regexp?.length) {
      throw new ValidationError(
        "Provide documentation keywords to search for, or a pattern with -e.",
        "keywords",
      );
    }
    yield new CommandOutput(await listDocs(query, flags.limit, flags.regexp));
  },
});
