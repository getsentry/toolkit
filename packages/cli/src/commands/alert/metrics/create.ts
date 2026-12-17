/**
 * sentry alert metrics create
 *
 * Create an organization-scoped metric alert rule.
 */

import type { SentryContext } from "../../../context.js";
import { createMetricAlertRule } from "../../../lib/api-client.js";
import { sentry } from "../../../lib/app-identity.js";
import {
  type ParsedOrgProject,
  parseOrgProjectInput,
} from "../../../lib/arg-parsing.js";
import { buildCommand, numberParser } from "../../../lib/command.js";
import {
  aggregateParser,
  choiceParser,
  parseEnvironment,
  ORG_PROJECT_TARGET,
  parseOwner,
  parseProjectList,
  parseText,
  parseWorkflowList,
} from "../../../lib/completion-target.js";
import { stringifyUnknown, ValidationError } from "../../../lib/errors.js";
import { warning } from "../../../lib/formatters/colors.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import { DRY_RUN_ALIASES, DRY_RUN_FLAG } from "../../../lib/mutate-command.js";
import {
  type BoundArguments,
  boundArguments,
  formatArgs,
  type PositionalArg,
} from "../../../lib/positional-parse.js";
import { resolveEffectiveOrg } from "../../../lib/region.js";
import { resolveOrgOptionalTarget } from "../../../lib/resolve-target.js";
import { applySentryUrlContext } from "../../../lib/sentry-url-parser.js";
import {
  METRIC_ALERT_DATASET_BRIEF,
  METRIC_ALERT_DATASET_NAMES,
  parseMetricTriggers,
} from "../../../types/metric-alert.js";
import {
  METRIC_ALERT_FIELD_COMPLETION,
  METRIC_TIME_WINDOW_VALUES,
  normalizeProjectList,
  parseJsonObjectList,
  parseWorkflowIds,
  resolveMetricDataset,
  validateMetricDataset,
  validateMetricTimeWindow,
} from "../mutation-utils.js";
import { metricAlertStatusLabel } from "./status.js";
import type {
  MetricAlertCreateBody,
  MetricAlertCreateOutput,
} from "../../../output-schemas/alert.js";
import { MetricAlertCreateOutputSchema } from "../../../generated/output-schemas/alert.js";

type CreateFlags = {
  readonly aggregate: string;
  readonly dataset: string;
  readonly "time-window": number;
  readonly environment?: string;
  readonly owner?: string;
  readonly workflow?: string[];
  /** Old form of the `<name>` argument */
  readonly name?: string;
  /** Old form of the `<query>` argument */
  readonly query?: string;
  /** Old form of the `<trigger...>` arguments */
  readonly trigger?: string[];
  /** Old form of the projects in the target; adds to them */
  readonly project?: string[];
  readonly "dry-run": boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

function formatCreated(result: MetricAlertCreateOutput): string {
  if (result.dryRun) {
    return `Would create metric alert rule '${result.name}' in ${result.org}.`;
  }
  return `Created metric alert rule ${result.id ?? "(unknown id)"} in ${result.org}: ${result.name} (${result.status ?? "active"}).`;
}

const CREATE_ARGS = [
  { name: "org/project" },
  { name: "name" },
  { name: "query" },
  { name: "trigger", variadic: true },
] as const satisfies readonly PositionalArg[];
const usageHint = () => sentry`alert metrics create ${formatArgs(CREATE_ARGS)}`;

/**
 * `alert metrics create` arguments, in the order they are passed. The old
 * form passes only the target and the rest as flags, so each one after it may
 * be missing.
 */
type CreateInput = {
  readonly target: ParsedOrgProject;
  readonly name: string | undefined;
  readonly query: string | undefined;
  readonly triggers: readonly string[];
};

/** Where the rule goes: its organization and the projects it watches. */
type CreateTarget = {
  readonly org: string;
  readonly projects: readonly string[];
};

const MISSING_ARGUMENTS =
  "Pass the project target, the rule name, the query, then at least one trigger.";

/**
 * Parse `<org>/<project>[,<project>...] <name> <query> <trigger...>`. Only
 * the target is required here: `func` takes the rest from the old flags when
 * they are not passed as arguments.
 *
 * @throws {ValidationError} When no argument is given, or the target is not
 *   a valid project target
 */
function parseCreateInput(args: readonly string[]): CreateInput {
  const [target, name, query, ...triggers] = args;
  if (target === undefined) {
    throw new ValidationError(`${MISSING_ARGUMENTS}\n\nUsage: ${usageHint()}`);
  }
  return {
    target: parseOrgProjectInput(target, { multi: true }).parsed,
    name,
    query,
    triggers,
  };
}

/**
 * Take a value from its argument or from its old flag.
 *
 * @throws {ValidationError} When it is passed both ways
 */
function argumentOrFlag<T>(
  argument: T | undefined,
  flag: T | undefined,
  name: string,
): T | undefined {
  if (argument !== undefined && flag !== undefined) {
    throw new ValidationError(
      `Pass the ${name} as an argument or with --${name}, not both.\n\n` +
        `Usage: ${usageHint()}`,
      name,
    );
  }
  return argument ?? flag;
}

/**
 * The rule's name, query, and triggers, from the arguments or the old flags.
 *
 * @throws {ValidationError} When one is missing or passed both ways
 */
function createFields(
  input: CreateInput,
  flags: CreateFlags,
): { name: string; query: string; triggers: readonly string[] } {
  const name = argumentOrFlag(input.name, flags.name, "name");
  const query = argumentOrFlag(input.query, flags.query, "query");
  const triggers = argumentOrFlag(
    input.triggers.length > 0 ? input.triggers : undefined,
    flags.trigger,
    "trigger",
  );
  if (name === undefined || query === undefined || !triggers?.length) {
    throw new ValidationError(`${MISSING_ARGUMENTS}\n\nUsage: ${usageHint()}`);
  }
  return { name, query, triggers };
}

/**
 * Resolve the organization and the project slugs of the target. A bare
 * `<project>` finds its organization; the slugs of `<org>/<p1>,<p2>` go to
 * Sentry as typed. A target that names only an organization (`<org>/`, as
 * the old form passed it) gives no projects.
 */
async function resolveCreateTarget(
  input: CreateInput,
  context: SentryContext,
  raw: readonly string[],
): Promise<CreateTarget> {
  const { baseUrl } = parseOrgProjectInput(raw[0], { multi: true });
  if (baseUrl) {
    applySentryUrlContext(baseUrl);
  }
  const { target } = input;
  if (target.type === "explicit") {
    return {
      org: await resolveEffectiveOrg(target.org),
      projects: target.projects ?? [target.project],
    };
  }
  const resolved = await resolveOrgOptionalTarget(
    target,
    context.cwd,
    "alert metrics create",
    usageHint(),
  );
  return {
    org: resolved.org,
    projects: resolved.project ? [resolved.project] : [],
  };
}

export const createCommand = buildCommand({
  docs: {
    brief: "Create a metric alert rule",
    fullDescription:
      "Create a metric alert rule (a metric monitor in the detectors API).\n\n" +
      "Pass the project target (one or more comma-separated projects), the rule\n" +
      "name, the query, then one or more triggers. The older --name, --query,\n" +
      "--trigger and --project flags still work in place of those arguments.\n\n" +
      "Defaults:\n" +
      "  --dataset spans, --aggregate count(), --time-window 60\n\n" +
      "Optional fields:\n" +
      "  --environment, --owner, --workflow\n\n" +
      "Triggers (a JSON object per argument, or one JSON array):\n" +
      '  {"alertThreshold":N, "label":"critical"|"warning", "resolveThreshold":N, "thresholdType":0|1}\n' +
      "  thresholdType 0 alerts above the threshold (default), 1 below. Without resolveThreshold\n" +
      "  the rule resolves at the critical threshold. Native detector conditions\n" +
      '  ({"type":"gt","comparison":N,"conditionResult":75}) are passed through as-is.\n' +
      "  Notifications are not part of triggers: pass --workflow with an existing alert id.",
    examples: [
      {
        description: "Alert when more than 100 spans match in an hour",
        run: "alert metrics create my-org/my-project 'Checkout errors' 'span.status:internal_error' '{\"alertThreshold\":100}'",
      },
      {
        description:
          "Alert when P95 span duration goes above 500ms across two projects",
        run: "alert metrics create my-org/web,api 'P95 latency' 'environment:prod' '{\"alertThreshold\":500}' --aggregate 'p95(span.duration)' --time-window 5",
      },
      {
        description:
          "Preview an alert on any matching log line that notifies through an existing alert",
        run: "alert metrics create my-org/my-project 'AI chat failures' 'action:ai.chat result:error' '{\"alertThreshold\":0,\"resolveThreshold\":0}' --dataset logs --time-window 5 --workflow 12345 --dry-run",
      },
    ],
  },
  output: {
    human: formatCreated,
    schema: MetricAlertCreateOutputSchema,
  },
  parameters: {
    positional: boundArguments({
      args: CREATE_ARGS,
      brief:
        "<org>/<project>[,<project>...], the rule name, the query, then trigger JSON",
      kind: ORG_PROJECT_TARGET,
      parse: parseCreateInput,
      resolve: resolveCreateTarget,
    }),
    flags: {
      aggregate: {
        kind: "parsed",
        parse: aggregateParser(METRIC_ALERT_FIELD_COMPLETION),
        brief: "Aggregate expression (for example count(), p95(span.duration))",
        default: "count()",
      },
      dataset: {
        kind: "parsed",
        parse: choiceParser(METRIC_ALERT_DATASET_NAMES),
        brief: METRIC_ALERT_DATASET_BRIEF,
        default: "spans",
      },
      "time-window": {
        kind: "parsed",
        parse: choiceParser(METRIC_TIME_WINDOW_VALUES, numberParser),
        brief: "Evaluation window in minutes",
        default: "60",
      },
      environment: {
        kind: "parsed",
        parse: parseEnvironment,
        optional: true,
        brief: "Environment filter",
      },
      owner: {
        kind: "parsed",
        parse: parseOwner,
        optional: true,
        brief: "Owner value accepted by Sentry API",
      },
      workflow: {
        kind: "parsed",
        parse: parseWorkflowList,
        variadic: true,
        optional: true,
        brief: "Alert (workflow) id to notify (repeatable or comma-separated)",
      },
      name: {
        kind: "parsed",
        parse: parseText,
        optional: true,
        hidden: true,
        brief: "Old form of the <name> argument",
      },
      query: {
        kind: "parsed",
        parse: parseText,
        optional: true,
        hidden: true,
        brief: "Old form of the <query> argument",
      },
      trigger: {
        kind: "parsed",
        parse: parseText,
        variadic: true,
        optional: true,
        hidden: true,
        brief: "Old form of the <trigger...> arguments",
      },
      project: {
        kind: "parsed",
        parse: parseProjectList,
        variadic: true,
        optional: true,
        hidden: true,
        brief:
          "Old form of the projects in the target (repeatable or comma-separated)",
      },
      "dry-run": DRY_RUN_FLAG,
    },
    aliases: { ...DRY_RUN_ALIASES, t: "trigger", p: "project" },
  },
  async *func(
    this: SentryContext,
    flags: CreateFlags,
    target: BoundArguments<CreateInput, CreateTarget>,
  ) {
    const {
      name,
      query: rawQuery,
      triggers: rawTriggers,
    } = createFields(target.parsed, flags);
    if (!name.trim()) {
      throw new ValidationError("Rule name cannot be empty.", "name");
    }
    if (!rawQuery.trim()) {
      throw new ValidationError("query cannot be empty.", "query");
    }
    if (!flags.aggregate.trim()) {
      throw new ValidationError("aggregate cannot be empty.", "aggregate");
    }

    const {
      dataset,
      query,
      notice: datasetNotice,
    } = resolveMetricDataset(flags.dataset, rawQuery);
    validateMetricDataset(dataset);
    validateMetricTimeWindow(flags["time-window"]);
    if (datasetNotice) {
      this.stderr.write(`${warning(`Tip: ${datasetNotice}`)}\n`);
    }

    const triggers = parseMetricTriggers(
      parseJsonObjectList(rawTriggers, "trigger"),
    );
    const resolved = await target.resolved;
    const orgSlug = resolved.org;
    const projects = [
      ...new Set([
        ...resolved.projects,
        ...(normalizeProjectList(flags.project) ?? []),
      ]),
    ];
    if (projects.length === 0) {
      throw new ValidationError(
        "A metric alert rule needs at least one project.\n\n" +
          `Usage: ${usageHint()}`,
        "project",
      );
    }

    const body: MetricAlertCreateBody = {
      name,
      query,
      aggregate: flags.aggregate,
      dataset,
      timeWindow: flags["time-window"],
      triggers,
      projects,
    };
    if (flags.environment !== undefined) {
      body.environment = flags.environment;
    }
    if (flags.owner !== undefined) {
      body.owner = flags.owner;
    }
    const workflowIds = parseWorkflowIds(flags.workflow);
    if (workflowIds) {
      body.workflowIds = workflowIds;
    }

    if (flags["dry-run"]) {
      yield new CommandOutput({
        org: orgSlug,
        name,
        dryRun: true,
        body,
      } satisfies MetricAlertCreateOutput);
      return { hint: "Dry run - no metric alert rule was created." };
    }

    const created = await createMetricAlertRule(orgSlug, body);
    yield new CommandOutput({
      org: orgSlug,
      id: stringifyUnknown(created["id"] ?? ""),
      name: stringifyUnknown(created["name"] ?? name),
      status: metricAlertStatusLabel(created["status"]),
    } satisfies MetricAlertCreateOutput);
    return;
  },
});
