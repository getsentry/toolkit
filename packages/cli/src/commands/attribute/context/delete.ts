/**
 * sentry attribute context delete
 *
 * Delete the description Sentry shows for a custom attribute (its brief,
 * details, and examples) from one project or the whole organization.
 *
 * Uses `buildDeleteCommand` for `--yes`/`--force`/`--dry-run` and the
 * non-interactive guard. The target positional takes several arguments, so
 * it refuses an auto-detected target itself (`explicitOnly`).
 */

import type { SentryContext } from "../../../context.js";
import { AttributeContextDeleteOutputSchema } from "../../../generated/output-schemas/attribute.js";
import type { TraceItemAttributeValueType } from "../../../lib/api/traces.js";
import { deleteAttributeContext } from "../../../lib/api-client.js";
import { ATTRIBUTE_DATASETS } from "../../../lib/attribute-details.js";
import { ORG_PROJECT_TARGET } from "../../../lib/completion-target.js";
import { formatAttributeContextDeleted } from "../../../lib/formatters/attribute.js";
import { datasetDisplayName } from "../../../lib/datasets.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import {
  buildDeleteCommand,
  confirmByTyping,
  isConfirmationBypassed,
} from "../../../lib/mutate-command.js";
import { withProgress } from "../../../lib/polling.js";
import { boundArguments } from "../../../lib/positional-parse.js";
import {
  type AttributeContextDeleteArguments,
  contextProjectParam,
  deleteUsageHint,
  parseContextDeleteArguments,
  resolveContextTarget,
} from "./positional.js";
import {
  CONTEXT_TYPE_FLAG,
  CONTEXT_DATASET_FLAG,
  contextScopeLabel,
  datasetsLabel,
  findOwnContexts,
  parseContextDatasets,
  resolveContextAttribute,
  sendContextRequest,
} from "./shared.js";

type DeleteFlags = {
  readonly type?: TraceItemAttributeValueType;
  readonly dataset?: string[];
  readonly yes: boolean;
  readonly force: boolean;
  readonly "dry-run": boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

export const deleteCommand = buildDeleteCommand({
  docs: {
    brief: "Delete a custom attribute's context",
    examples: [
      {
        description: "Delete an attribute's context in one project",
        run: "attribute context delete my-org/web cart.total --type number",
      },
      {
        description: "Delete the organization-wide context without prompting",
        run: "attribute context delete my-org/ cart.total --type number --yes",
      },
      {
        description: "Preview deleting it from logs only",
        run: "attribute context delete my-org/web checkout.step --dataset logs --dry-run",
      },
    ],
  },
  output: {
    human: formatAttributeContextDeleted,
    schema: AttributeContextDeleteOutputSchema,
  },
  parameters: {
    positional: boundArguments({
      placeholder: "attribute",
      brief: "(<org>/<project> | <org>/) <attribute name or typed key>",
      kind: ORG_PROJECT_TARGET,
      parse: parseContextDeleteArguments,
      resolve: (input, context: SentryContext) =>
        resolveContextTarget(input, context.cwd, {
          commandName: "attribute context delete",
          usageHint: deleteUsageHint(),
          explicitOnly: true,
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
    flags: DeleteFlags,
    target: AttributeContextDeleteArguments,
  ) {
    const attribute = resolveContextAttribute(
      target.parsed.attribute,
      flags.type,
    );
    const datasetsFlag = parseContextDatasets(flags.dataset);

    const resolved = await target.resolved;
    const project = contextProjectParam(resolved);
    const contexts = await withProgress(
      { message: "Finding the attribute's context...", json: flags.json },
      () =>
        findOwnContexts(
          resolved.org,
          attribute,
          resolved,
          datasetsFlag ?? ATTRIBUTE_DATASETS,
        ),
    );
    // Context can't be read for an attribute that wasn't stored lately, but
    // deleting needs no stored data, so it is deleted without being shown.
    const datasets = contexts?.map((c) => c.dataset) ??
      datasetsFlag ?? [...ATTRIBUTE_DATASETS];

    const result = {
      org: resolved.org,
      project: resolved.project ?? null,
      attribute: attribute.name,
      type: attribute.type,
      datasets,
      contexts: contexts ?? [],
      deleted: false,
    };

    const [first, ...rest] = datasets;
    if (!first) {
      // The target has no context of its own: nothing to delete
      yield new CommandOutput(result);
      return;
    }

    if (flags["dry-run"]) {
      yield new CommandOutput({ ...result, dryRun: true });
      return;
    }

    if (!isConfirmationBypassed(flags)) {
      const briefs = result.contexts.map(
        (c) => `${datasetDisplayName(c.dataset)}: ${c.brief ?? ""}\n`,
      );
      const confirmed = await confirmByTyping(
        attribute.name,
        `${briefs.join("")}Type '${attribute.name}' to delete its context from ${datasetsLabel(datasets)} in ${contextScopeLabel(resolved)}:`,
      );
      if (!confirmed) {
        yield new CommandOutput(result);
        return;
      }
    }

    await sendContextRequest(
      { message: "Deleting context...", json: flags.json },
      { target: resolved, attribute, datasets },
      () =>
        deleteAttributeContext(resolved.org, {
          attributeKey: attribute.name,
          attributeType: attribute.type,
          datasets: [first, ...rest],
          project,
        }),
    );

    yield new CommandOutput({ ...result, deleted: true });
    if (resolved.project) {
      return {
        hint: `${resolved.project} now shows ${resolved.org}'s organization-wide context for ${attribute.name}, if it has one.`,
      };
    }
    return;
  },
});
