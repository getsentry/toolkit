/**
 * sentry attribute view
 *
 * Show one attribute's details: type, source, and description, plus stats
 * and changelog in the detailed view.
 */

import type { SentryContext } from "../../context.js";
import { AttributeViewOutputSchema } from "../../generated/output-schemas/attribute.js";
import type {
  TraceItemAttributeDataset,
  TraceItemAttributeValueType,
} from "../../lib/api/traces.js";
import { sentry } from "../../lib/app-identity.js";
import {
  type ParsedOrgProject,
  parseOrgProjectInput,
} from "../../lib/arg-parsing.js";
import {
  ATTRIBUTE_DATASET_PARSER as DATASETS,
  ATTRIBUTE_DATASETS,
  fetchAttributeView,
} from "../../lib/attribute-details.js";
import {
  ATTRIBUTE_TYPES,
  parseAttributeType,
  parseTypedAttributeKey,
} from "../../lib/attribute-search.js";
import { openInBrowser } from "../../lib/browser.js";
import { buildCommand } from "../../lib/command.js";
import {
  choiceParser,
  ORG_PROJECT_TARGET,
} from "../../lib/completion-target.js";
import { datasetDisplayName } from "../../lib/datasets.js";
import {
  ContextError,
  ResolutionError,
  ValidationError,
} from "../../lib/errors.js";
import {
  formatAttributeDetails,
  toAttributeViewOutput,
} from "../../lib/formatters/attribute.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import {
  applyFreshFlag,
  FRESH_ALIASES,
  FRESH_FLAG,
  LIST_PERIOD_FLAG,
  PERIOD_ALIASES,
} from "../../lib/list-command.js";
import { logger } from "../../lib/logger.js";
import { withProgress } from "../../lib/polling.js";
import {
  type BoundArguments,
  boundArguments,
} from "../../lib/positional-parse.js";
import {
  type ResolvedProjectBoundTarget,
  resolveProjectBoundTarget,
} from "../../lib/resolve-target.js";
import { applySentryUrlContext } from "../../lib/sentry-url-parser.js";
import { buildAttributeDetailsUrl } from "../../lib/sentry-web-urls.js";
import { type TimeRange, timeRangeToApiParams } from "../../lib/time-range.js";
import { shellQuote } from "../../lib/utils.js";
import { buildUsageTip } from "./list.js";

const log = logger.withTag("attribute.view");

const usageHint = () => sentry`attribute view [<org>/<project>] <attribute>`;

type ViewFlags = {
  readonly type?: TraceItemAttributeValueType;
  readonly dataset?: TraceItemAttributeDataset;
  readonly period: TimeRange;
  readonly web: boolean;
  readonly fresh: boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

/** `[<org>/<project>] <attribute>`, parsed. */
type AttributeViewInput = {
  target: ParsedOrgProject;
  attribute: string;
  baseUrl?: string | undefined;
};

/**
 * Parse `[<org>/<project>] <attribute>`. One argument is the attribute and
 * the project is auto-detected. Has no side effects.
 *
 * @internal Exported for testing
 */
export function parseAttributeViewArguments(
  args: readonly string[],
): AttributeViewInput {
  if (args.length === 0) {
    throw new ContextError("Attribute name", usageHint(), []);
  }
  if (args.length > 2) {
    throw new ValidationError(
      `Expected at most 2 arguments, got ${args.length}: ${usageHint()}`,
      "attribute",
    );
  }
  const [targetArg, attribute = ""] =
    args.length === 2 ? args : [undefined, args[0]];
  const { parsed, baseUrl } = parseOrgProjectInput(targetArg);
  return { target: parsed, attribute, baseUrl };
}

export type AttributeViewArguments = BoundArguments<
  AttributeViewInput,
  ResolvedProjectBoundTarget & { attribute: string }
>;

/**
 * The error for an attribute Sentry has no stored data for, suggesting the
 * other `types` when the type was only assumed.
 */
export function attributeNotFoundError(
  attribute: {
    readonly name: string;
    readonly type: string;
    readonly defaulted: boolean;
  },
  where: string,
  listCommand: string,
  types: readonly string[],
): ResolutionError {
  const others = new Intl.ListFormat("en", { type: "disjunction" }).format(
    types.filter((type) => type !== "string"),
  );
  return new ResolutionError(
    `Attribute '${attribute.name}' (${attribute.type})`,
    `wasn't found ${where}`,
    listCommand,
    attribute.defaulted
      ? [`It may not be a string attribute; pass --type ${others}`]
      : [],
  );
}

/**
 * Pick the name and type to look up. A typed key from `attribute list`
 * carries its type; otherwise `--type`, or `string`.
 *
 * @internal Exported for testing
 */
export function resolveAttributeNameAndType(
  attribute: string,
  flagType: TraceItemAttributeValueType | undefined,
): { name: string; type: TraceItemAttributeValueType; defaulted: boolean } {
  const typed = parseTypedAttributeKey(attribute);
  if (typed && flagType && typed.type !== flagType) {
    throw new ValidationError(
      `${attribute} is a ${typed.type} attribute, but --type is ${flagType}`,
      "type",
    );
  }
  const type = typed?.type ?? flagType;
  if (type) {
    return { name: typed?.name ?? attribute, type, defaulted: false };
  }
  return { name: attribute, type: "string", defaulted: true };
}

export const viewCommand = buildCommand({
  docs: {
    brief: "View an attribute's details",
    fullDescription: "Show details about one span, log, or metric attribute.",
    examples: [
      {
        description: "View a span attribute in a project",
        run: "attribute view my-org/my-project http.request.method",
      },
      {
        description: "View a custom numeric attribute by its typed key",
        run: "attribute view my-org/my-project 'tags[cart.total,number]'",
      },
      {
        description: "View a custom numeric attribute by name",
        run: "attribute view my-org/my-project cart.total --type number",
      },
      {
        description: "Select fields as JSON",
        run: "attribute view my-org/my-project http.request.method --json --fields name,type,source",
      },
    ],
  },
  output: {
    human: formatAttributeDetails,
    schema: AttributeViewOutputSchema,
  },
  parameters: {
    positional: boundArguments({
      placeholder: "attribute",
      brief: "[<org>/<project>] <attribute name or typed key>",
      kind: ORG_PROJECT_TARGET,
      parse: parseAttributeViewArguments,
      resolve: async (input, context: SentryContext) => {
        if (input.baseUrl) {
          applySentryUrlContext(input.baseUrl);
        }
        const resolved = await resolveProjectBoundTarget(
          input.target,
          context.cwd,
          "attribute view",
          { usageHint: usageHint() },
        );
        return { ...resolved, attribute: input.attribute };
      },
    }),
    flags: {
      type: {
        kind: "parsed",
        parse: choiceParser(ATTRIBUTE_TYPES, parseAttributeType),
        brief: `Attribute type: ${ATTRIBUTE_TYPES.join(", ")} (string when omitted)`,
        optional: true,
      },
      dataset: {
        kind: "parsed",
        parse: choiceParser(DATASETS.names, DATASETS.parse),
        brief: `Only look in one dataset (${DATASETS.names.join(", ")})`,
        optional: true,
      },
      period: LIST_PERIOD_FLAG,
      web: {
        kind: "boolean",
        brief: "Open the attribute's page in the browser",
        default: false,
        hidden: true,
      },
      fresh: FRESH_FLAG,
    },
    aliases: { ...FRESH_ALIASES, ...PERIOD_ALIASES, d: "dataset", w: "web" },
  },
  async *func(
    this: SentryContext,
    flags: ViewFlags,
    target: AttributeViewArguments,
  ) {
    applyFreshFlag(flags);
    const { org, project, attribute } = await target.resolved;
    const { name, type, defaulted } = resolveAttributeNameAndType(
      attribute,
      flags.type,
    );

    const view = await withProgress(
      { message: "Fetching attribute...", json: flags.json },
      () =>
        fetchAttributeView(org, {
          attributeName: name,
          attributeType: type,
          key: parseTypedAttributeKey(attribute) ? attribute : undefined,
          datasets: flags.dataset ? [flags.dataset] : undefined,
          project,
          ...timeRangeToApiParams(flags.period),
        }),
    );
    if (!view) {
      const dataset = flags.dataset && datasetDisplayName(flags.dataset);
      throw attributeNotFoundError(
        { name, type, defaulted },
        `in ${org}/${project}${dataset ? ` ${dataset}` : ""}`,
        sentry`attribute list ${org}/${project} ${shellQuote(name)}${dataset ? ` --dataset ${dataset}` : ""}`,
        ATTRIBUTE_TYPES,
      );
    }

    // Only the detailed view has a page.
    const url =
      view.details === "full"
        ? buildAttributeDetailsUrl(
            org,
            project,
            view.attribute.attributeType,
            view.attribute.name,
            view.attribute.attributeSource.source_type,
          )
        : undefined;
    const output = toAttributeViewOutput(view, { org, project, url });
    if (flags.web) {
      if (output.url) {
        await openInBrowser(output.url, "attribute");
        return;
      }
      log.warn("Attribute web page is not currently available.");
    }
    yield new CommandOutput(output);

    const dataset =
      flags.dataset ??
      ATTRIBUTE_DATASETS.find((d) => output.datasets.includes(d)) ??
      "spans";
    const tip = buildUsageTip(dataset, org, project, [
      {
        key: output.key,
        name: output.name,
        type: output.type,
        source: output.source,
      },
    ]);
    const hint = [output.url && `Open in Sentry: ${output.url}`, tip]
      .filter(Boolean)
      .join("\n");
    return { hint: hint || undefined };
  },
});
