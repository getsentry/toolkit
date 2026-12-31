/**
 * The `[<org>/[<project>/]]<metric>` positional of `sentry metric explore`,
 * in the ID grammar of `id-arguments.ts` with {@link ID_KINDS.metric}:
 *
 * - `<metric>`: the org and project are auto-detected
 * - `<org>/<metric>` and `<org>/<project>/<metric>`, for a metric name with
 *   a dot, such as `llm.token_usage`
 * - `<target> <metric>`, for any metric name (`my-org/ button_click`)
 * - `<target>` alone, for raw tracemetrics aggregates in `--field`
 *
 * As in the dashboard commands, a bare word is the metric name. It names a
 * project instead when the command needs no metric name: with the hidden
 * `--metric` flag, or a raw aggregate in `--field`.
 */

import { isAggregateFieldOrEquation } from "@sentry/toolkit-core/events-fields";
import type { SentryContext } from "../../context.js";
import { sentry } from "../../lib/app-identity.js";
import {
  type ParsedOrgProject,
  parseOrgProjectInput,
} from "../../lib/arg-parsing.js";
import { ORG_PROJECT_TARGET } from "../../lib/completion-target.js";
import { ValidationError } from "../../lib/errors.js";
import {
  ID_KINDS,
  isMetricName,
  parseIdArguments,
} from "../../lib/id-arguments.js";
import { logger } from "../../lib/logger.js";
import {
  type BoundArguments,
  boundArguments,
  formatArgs,
  type PositionalArg,
} from "../../lib/positional-parse.js";
import {
  type ResolvedOrgOptionalTarget,
  resolveOrgOptionalTarget,
} from "../../lib/resolve-target.js";
import { applySentryUrlContext } from "../../lib/sentry-url-parser.js";

const COMMAND = "metric explore";

const ARGS: readonly PositionalArg[] = [
  { name: "metric", prefix: "org/[project]", optional: true },
];
const usageHint = () => sentry`${COMMAND} ${formatArgs(ARGS)}`;

/** The target and metric name, parsed. */
type MetricInput = {
  readonly target: ParsedOrgProject;
  readonly metric?: string;
  /**
   * The project a bare word read as {@link metric} names instead, when the
   * command needs no metric name
   */
  readonly bareProject?: ParsedOrgProject;
  /** Server of a pasted Sentry URL, for `applySentryUrlContext` */
  readonly baseUrl?: string;
  /** Warnings to log, such as for reversed arguments */
  readonly warnings: readonly string[];
};

/** The positional of `metric explore`, resolved to its org and project. */
export type MetricArguments = BoundArguments<
  MetricInput,
  ResolvedOrgOptionalTarget
>;

/**
 * Parse `[<org>/[<project>/]]<metric>` without side effects.
 *
 * @throws {ValidationError} When the target or metric name is malformed
 */
function parseMetricInput(args: readonly string[]): MetricInput {
  const { target, ids, warnings, baseUrl } = parseIdArguments(
    args,
    ID_KINDS.metric,
    { usageHint: usageHint(), optional: true },
  );
  const input = parseOrgProjectInput(target);
  const [metric] = ids;
  const url = baseUrl ?? input.baseUrl;
  const common = { warnings, ...(url && { baseUrl: url }) };
  // Only a bare word: `/cli` and a project name with spaces name a project.
  if (
    metric === undefined &&
    target !== undefined &&
    isMetricName(target) &&
    input.parsed.type === "project-search" &&
    input.parsed.org === undefined
  ) {
    return {
      ...common,
      target: { type: "auto-detect" },
      metric: target,
      bareProject: input.parsed,
    };
  }
  return { ...common, target: input.parsed, ...(metric && { metric }) };
}

/** The `[<org>/[<project>/]]<metric>` positional of `metric explore`. */
export const metricArguments = boundArguments({
  args: ARGS,
  brief: "[<org>/[<project>/]]<metric>, or <target> <metric>",
  kind: ORG_PROJECT_TARGET,
  parse: parseMetricInput,
  resolve: async (input: MetricInput, context: SentryContext) => {
    if (input.baseUrl) {
      applySentryUrlContext(input.baseUrl);
    }
    for (const warning of input.warnings) {
      logger.warn(warning);
    }
    return await resolveOrgOptionalTarget(
      input.target,
      context.cwd,
      COMMAND,
      usageHint(),
    );
  },
});

/**
 * The org, project, and metric name `metric explore` queries: the metric
 * from the positional or the hidden `--metric` flag.
 *
 * @throws {ValidationError} When both name a metric
 */
export async function resolveMetricArguments(
  args: MetricArguments,
  flags: { readonly metric?: string; readonly field?: readonly string[] },
  cwd: string,
): Promise<ResolvedOrgOptionalTarget & { readonly metric?: string }> {
  const { metric, bareProject } = args.parsed;
  const rawAggregates = flags.field?.some(isAggregateFieldOrEquation) ?? false;
  if (bareProject && (flags.metric || rawAggregates)) {
    const target = await resolveOrgOptionalTarget(
      bareProject,
      cwd,
      COMMAND,
      usageHint(),
    );
    return { ...target, ...(flags.metric && { metric: flags.metric }) };
  }
  if (metric && flags.metric) {
    throw new ValidationError(
      `Pass the metric once: '${metric}' as the argument, or --metric '${flags.metric}'.`,
      "metric",
    );
  }
  const target = await args.resolved;
  const name = metric ?? flags.metric;
  return { ...target, ...(name && { metric: name }) };
}
