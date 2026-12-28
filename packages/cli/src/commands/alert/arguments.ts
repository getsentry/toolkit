/**
 * Alert rule positionals, parsed before `func` runs.
 *
 * {@link alertRuleParameter} takes a rule ID or name and where to find it:
 * `[<org>/]<project>/<rule>` for issue alerts, `<org>/<rule>` for metric
 * alerts, read by the ID grammar of `id-arguments.ts`. Everything after the
 * project or org is the rule, so a name may hold spaces and slashes.
 *
 * The parse has no side effects.
 */

import {
  firstNonBlankLine,
  type ParsedOrgProject,
  parseOrgProjectInput,
} from "../../lib/arg-parsing.js";
import type {
  ORG_PROJECT_TARGET,
  ORG_TARGET,
} from "../../lib/completion-target.js";
import {
  type BoundPositional,
  boundPositional,
} from "../../lib/positional-parse.js";
import type { LazyCommand } from "../../lib/app-identity.js";
import { ID_KINDS, parseIdArguments } from "../../lib/id-arguments.js";

/** A rule ID or name and the target to find it in. */
export type AlertRuleRef = {
  /** The rule's numeric ID or name, as typed */
  readonly ref: string;
  /** Where to look the rule up */
  readonly target: ParsedOrgProject;
};

/**
 * An alert rule positional. `await rule.resolved` yields the rule
 * reference; the command then looks the rule up in the target's projects or
 * org.
 */
export type AlertRuleArgument = BoundPositional<AlertRuleRef, AlertRuleRef>;

/**
 * The rule parameter of an alert command's tuple positional.
 *
 * @param options.rule - The rule's kind in `ID_KINDS`: issue rules live in a
 *   project, metric rules in an org
 * @param options.kind - Shell completion for the target part
 */
export function alertRuleParameter(options: {
  readonly placeholder: string;
  readonly brief: string;
  readonly kind: typeof ORG_TARGET | typeof ORG_PROJECT_TARGET;
  readonly rule: "issueAlertRule" | "metricAlertRule";
  readonly usageHint: LazyCommand;
}) {
  const { placeholder, brief, kind, rule, usageHint } = options;
  const parse = (raw: string | undefined): AlertRuleRef => {
    // Agents can append lines to a value; the first non-blank one is the rule
    const { target, ids, name } = parseIdArguments(
      raw === undefined ? [] : [firstNonBlankLine(raw)],
      ID_KINDS[rule],
      { usageHint: usageHint(), needsProject: rule === "issueAlertRule" },
    );
    return {
      ref: name ?? ids[0] ?? "",
      target: parseOrgProjectInput(target).parsed,
    };
  };
  return {
    placeholder,
    brief,
    parse: boundPositional(kind, parse, async (rule: AlertRuleRef) => rule),
  } as const;
}
