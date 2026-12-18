import type { SentryContext } from "../../context.js";
import { DocsQueryOutputSchema } from "../../generated/output-schemas/docs.js";
import type { DocsQueryOutputSchema as DocsQueryOutputSchemaSource } from "../../output-schemas/docs.js";
import type { InferOutput } from "valibot";
import { buildCommand } from "../../lib/command.js";
import { detectDocsContext } from "../../lib/docs-context.js";
import { queryDocs } from "../../lib/docs-service.js";
import { ValidationError } from "../../lib/errors.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { withProgress } from "../../lib/polling.js";
import { joinTextWords, textPositional } from "../../lib/text-positional.js";

type QueryFlags = { readonly fields?: string[]; readonly json: boolean };
type QueryOutput = InferOutput<typeof DocsQueryOutputSchemaSource>;

/** Friendly wait messages for a docs-MCP request without measurable stages. */
const DOCS_QUERY_PROGRESS_MESSAGES = [
  "Finding the relevant bits…",
  "Cross-checking the details…",
  "It’s getting there…",
  "Collecting trusted sources…",
] as const;

function formatQueryHuman(data: QueryOutput): string {
  return data.answer;
}

export const queryCommand = buildCommand({
  docs: {
    brief: "Ask a cited question about Sentry documentation",
    fullDescription:
      "Answer a natural-language Sentry documentation question using current docs.sentry.io pages. " +
      "The command automatically uses safe local project metadata (manifests and config presence only) to tailor the answer.",
    examples: [
      {
        description: "Ask a documentation question",
        run: 'docs "How do I configure tracing in Next.js?"',
      },
      {
        description: "Use the explicit subcommand",
        run: 'docs query "How do I upload source maps?"',
      },
      {
        description: "Use the search alias",
        run: 'docs search "How does session replay mask text?"',
      },
      {
        description: "Output the answer as JSON",
        run: 'docs "How do I configure tracing?" --json',
      },
    ],
  },
  output: { human: formatQueryHuman, schema: DocsQueryOutputSchema },
  parameters: {
    flags: {},
    positional: textPositional({
      placeholder: "question",
      brief: "Natural-language docs question",
    }),
  },
  async *func(this: SentryContext, _flags: QueryFlags, ...parts: string[]) {
    const query = joinTextWords(parts);
    if (!query) {
      throw new ValidationError(
        "Provide a documentation question.",
        "question",
      );
    }
    const detectedContext = await detectDocsContext(this.cwd);
    const result = await withProgress(
      {
        interactiveOnly: true,
        json: _flags.json,
        message: "Searching Sentry docs…",
        rotatingMessages: DOCS_QUERY_PROGRESS_MESSAGES,
        rotationIntervalMs: 4000,
      },
      async () => await queryDocs(query, detectedContext),
    );
    yield new CommandOutput({ ...result, detectedContext });
  },
});
