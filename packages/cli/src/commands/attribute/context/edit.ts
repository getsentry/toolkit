/**
 * sentry attribute context edit
 *
 * Save the description Sentry shows for a custom attribute: its brief,
 * details, and example values, for one project or the whole organization.
 * Fields left out keep their stored values; `attribute context delete` is
 * the only way to remove context.
 */

import type { SentryContext } from "../../../context.js";
import { AttributeContextEditOutputSchema } from "../../../generated/output-schemas/attribute.js";
import type { TraceItemAttributeValueType } from "../../../lib/api/traces.js";
import { saveAttributeContext } from "../../../lib/api-client.js";
import { sentry } from "../../../lib/app-identity.js";
import { buildCommand } from "../../../lib/command.js";
import {
  ORG_PROJECT_TARGET,
  parseText,
  textParser,
} from "../../../lib/completion-target.js";
import { ValidationError } from "../../../lib/errors.js";
import { formatAttributeContextSaved } from "../../../lib/formatters/attribute.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import { withProgress } from "../../../lib/polling.js";
import { boundArguments } from "../../../lib/positional-parse.js";
import { shellQuote } from "../../../lib/utils.js";
import {
  type AttributeContextEditArguments,
  contextProjectParam,
  editUsageHint,
  MAX_BRIEF_LENGTH,
  parseContextEditArguments,
  resolveContextTarget,
} from "./positional.js";
import {
  attributeNotFoundError,
  CONTEXT_TYPE_FLAG,
  contextDatasetFlag,
  contextScopeLabel,
  findAttributeDatasets,
  parseContextDatasets,
  resolveContextAttribute,
  sendContextRequest,
} from "./shared.js";

type EditFlags = {
  readonly type?: TraceItemAttributeValueType;
  readonly dataset?: string[];
  readonly details?: string;
  readonly example?: string[];
  readonly json: boolean;
  readonly fields?: string[];
};

/**
 * Parse `--details`: the notes, which must not be empty, since `edit` never
 * removes anything.
 *
 * @throws {ValidationError} When the value is blank
 */
function parseDetails(value: string): string {
  const details = value.trim();
  if (!details) {
    throw new ValidationError(
      "--details can't be empty. To remove the details, delete the attribute's context and save it again.",
      "details",
    );
  }
  return details;
}

export const editCommand = buildCommand({
  docs: {
    brief: "Save a custom attribute's context: brief, details, and examples",
    fullDescription:
      "Save the brief, details, and examples Sentry shows for a custom " +
      `attribute. The words after the attribute are the brief (at most ${MAX_BRIEF_LENGTH} characters).\n\n` +
      "New context needs a brief. Fields you leave out keep their saved " +
      "values; `--example` replaces all saved examples.\n\n" +
      "Use `<org>/<project>` for one project or `<org>/` for the whole " +
      "organization. A project's context overrides the organization's.",
    examples: [
      {
        description: "Describe an attribute in one project",
        run: "attribute context edit my-org/web cart.total Total cart value in USD --type number",
      },
      {
        description: "Describe it for the whole organization",
        run: "attribute context edit my-org/ cart.total Total cart value in USD --type number",
      },
      {
        description: "Replace the examples, keeping the saved brief",
        run: "attribute context edit my-org/web 'tags[cart.total,number]' -e 19.99 -e 250",
      },
      {
        description: "Add details in logs only",
        run: "attribute context edit my-org/web checkout.step --dataset logs --details 'Set by the checkout service'",
      },
    ],
  },
  output: {
    human: formatAttributeContextSaved,
    schema: AttributeContextEditOutputSchema,
  },
  parameters: {
    positional: boundArguments({
      placeholder: "attribute brief",
      brief:
        "[<org>/<project> | <org>/] <attribute name or typed key> [<brief>]",
      kind: ORG_PROJECT_TARGET,
      parse: parseContextEditArguments,
      resolve: (input, context: SentryContext) =>
        resolveContextTarget(input, context.cwd, {
          commandName: "attribute context edit",
          usageHint: editUsageHint(),
        }),
    }),
    flags: {
      type: CONTEXT_TYPE_FLAG,
      dataset: contextDatasetFlag("save in"),
      details: {
        kind: "parsed",
        parse: textParser(parseDetails),
        brief: "Longer notes about the attribute",
        optional: true,
      },
      example: {
        kind: "parsed",
        parse: parseText,
        brief: "Example value (repeatable); replaces the saved examples",
        variadic: true,
        optional: true,
      },
    },
    aliases: { d: "dataset", e: "example" },
  },
  async *func(
    this: SentryContext,
    flags: EditFlags,
    target: AttributeContextEditArguments,
  ) {
    const { brief } = target.parsed;
    if (
      brief === undefined &&
      flags.details === undefined &&
      !flags.example?.length
    ) {
      throw new ValidationError(
        "Nothing to change: pass a brief, --details, or --example.",
        "brief",
      );
    }
    const attribute = resolveContextAttribute(
      target.parsed.attribute,
      flags.type,
    );
    const datasetsFlag = parseContextDatasets(flags.dataset);

    const resolved = await target.resolved;
    const project = contextProjectParam(resolved);
    const datasets =
      datasetsFlag ??
      (await withProgress(
        { message: "Finding the attribute...", json: flags.json },
        () => findAttributeDatasets(resolved.org, attribute, project),
      ));
    if (!datasets) {
      throw attributeNotFoundError(
        attribute,
        resolved,
        `in ${contextScopeLabel(resolved)} in the last 90 days`,
      );
    }

    const contexts = await sendContextRequest(
      { message: "Saving context...", json: flags.json },
      { target: resolved, attribute, datasets },
      () =>
        saveAttributeContext(resolved.org, {
          attributeKey: attribute.name,
          attributeType: attribute.type,
          datasets,
          project,
          brief,
          additionalContext: flags.details,
          examples: flags.example,
        }),
    );

    yield new CommandOutput({
      org: resolved.org,
      project: resolved.project ?? null,
      attribute: attribute.name,
      type: attribute.type,
      contexts,
    });
    return {
      hint: `View it: ${sentry`attribute view ${resolved.org}/${resolved.project ?? "<project>"} ${shellQuote(attribute.key ?? attribute.name)}`}`,
    };
  },
});
