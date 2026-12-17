/**
 * Builds `attribute context brief`, `details`, and `examples`: each saves one
 * field of a custom attribute's context and leaves the others as they are.
 * They differ only in their positional and the field they send.
 */

import type { SentryContext } from "../../../context.js";
import { AttributeContextSaveOutputSchema } from "../../../generated/output-schemas/attribute.js";
import type {
  SaveAttributeContextOptions,
  TraceItemAttributeValueType,
} from "../../../lib/api/traces.js";
import { saveAttributeContext } from "../../../lib/api-client.js";
import { sentry } from "../../../lib/app-identity.js";
import { buildCommand } from "../../../lib/command.js";
import type { CommandExample } from "../../../lib/command-example.js";
import { ORG_PROJECT_TARGET } from "../../../lib/completion-target.js";
import {
  contextScopeLabel,
  formatAttributeContextSaved,
} from "../../../lib/formatters/attribute.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import { withProgress } from "../../../lib/polling.js";
import { boundArguments } from "../../../lib/positional-parse.js";
import { shellQuote } from "../../../lib/utils.js";
import {
  type AttributeContextValueArguments,
  type ContextValueArguments,
  contextProjectParam,
  resolveContextTarget,
} from "./positional.js";
import {
  CONTEXT_DATASET_FLAG,
  CONTEXT_TYPE_FLAG,
  contextAttributeNotFoundError,
  contextTargetOutput,
  DATASET_LOOKUP_PERIOD,
  findAttributeDatasets,
  parseContextDatasets,
  resolveContextAttribute,
  sendContextRequest,
} from "./shared.js";

type FieldFlags = {
  readonly type?: TraceItemAttributeValueType;
  readonly dataset?: string[];
  readonly json: boolean;
  readonly fields?: string[];
};

/** The fields of a context that one command saves. */
type ContextFields = Pick<
  SaveAttributeContextOptions,
  "brief" | "additionalContext" | "examples"
>;

/**
 * Build a command that saves one field of an attribute's context.
 *
 * @param options.name - The subcommand, e.g. `brief`
 * @param options.docs - The command's help
 * @param options.placeholder - The positional's placeholder in usage lines
 * @param options.valueBrief - The value's part of the positional's help
 * @param options.usageHint - Usage line for errors
 * @param options.parse - Parses the positional; must have no side effects
 * @param options.toFields - The fields to send for the parsed value
 */
export function buildContextFieldCommand<T>(options: {
  readonly name: string;
  readonly docs: {
    readonly brief: string;
    readonly fullDescription: string;
    readonly examples: readonly CommandExample[];
  };
  readonly placeholder: string;
  readonly valueBrief: string;
  readonly usageHint: () => string;
  readonly parse: (args: readonly string[]) => ContextValueArguments<T>;
  readonly toFields: (value: T) => ContextFields;
}) {
  const commandName = `attribute context ${options.name}`;
  return buildCommand({
    docs: options.docs,
    output: {
      human: formatAttributeContextSaved,
      schema: AttributeContextSaveOutputSchema,
    },
    parameters: {
      positional: boundArguments({
        placeholder: options.placeholder,
        brief: `[<org>/<project> | <org>/] <attribute name or typed key> ${options.valueBrief}`,
        kind: ORG_PROJECT_TARGET,
        parse: options.parse,
        resolve: (input, context: SentryContext) =>
          resolveContextTarget(input, context.cwd, {
            commandName,
            usageHint: options.usageHint(),
          }),
      }),
      flags: {
        type: CONTEXT_TYPE_FLAG,
        dataset: CONTEXT_DATASET_FLAG,
      },
      aliases: { d: "dataset" },
    },
    async *func(
      this: SentryContext,
      flags: FieldFlags,
      target: AttributeContextValueArguments<T>,
    ) {
      const attribute = resolveContextAttribute(
        target.parsed.attribute,
        flags.type,
      );
      const datasetsFlag = parseContextDatasets(flags.dataset);

      const resolved = await target.resolved;
      const datasets =
        datasetsFlag ??
        (await withProgress(
          { message: "Finding the attribute...", json: flags.json },
          () => findAttributeDatasets(resolved, attribute),
        ));
      if (!datasets) {
        throw contextAttributeNotFoundError(
          attribute,
          resolved,
          `in ${contextScopeLabel(resolved)} in the last ${DATASET_LOOKUP_PERIOD}`,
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
            project: contextProjectParam(resolved),
            ...options.toFields(target.parsed.value),
          }),
      );

      yield new CommandOutput({
        ...contextTargetOutput(resolved, attribute),
        contexts,
      });
      return {
        hint: `View it: ${sentry`attribute view ${resolved.org}/${resolved.project ?? "<project>"} ${shellQuote(attribute.key ?? attribute.name)}`}`,
      };
    },
  });
}
