import type { SentryContext } from "../../../context.js";
import { IssueAlertViewOutputSchema } from "../../../generated/output-schemas/alert.js";
import { sentry } from "../../../lib/app-identity.js";
import { openInBrowser } from "../../../lib/browser.js";
import { buildCommand } from "../../../lib/command.js";
import { ContextError } from "../../../lib/errors.js";
import { filterFieldsIfSet } from "../../../lib/formatters/json.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import { resolveProjectBoundTargets } from "../../../lib/resolve-target.js";
import { buildIssueAlertsUrl } from "../../../lib/sentry-web-urls.js";
import type { AlertRuleArgument } from "../arguments.js";
import {
  type IssueRuleResolution,
  issueRuleParameter,
  resolveIssueAlertRule,
} from "./rule-resolve.js";

const usageHint = () =>
  sentry`alert issues view <org>/<project>/<rule-id-or-name>`;

type ViewFlags = {
  readonly web: boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

type IssueAlertViewResult = IssueRuleResolution;

function formatIssueAlertView(data: IssueRuleResolution): string {
  const { target, rule } = data;
  return [
    `Issue alert rule in ${target.org}/${target.project}:`,
    "",
    `ID:           ${rule.id}`,
    `Name:         ${rule.name}`,
    `Status:       ${rule.status}`,
    `Action Match: ${rule.actionMatch}`,
    `Frequency:    ${rule.frequency}m`,
    `Conditions:   ${rule.conditions?.length ?? 0}`,
    `Actions:      ${rule.actions?.length ?? 0}`,
    `Environment:  ${rule.environment ?? "all"}`,
    `Owner:        ${rule.owner ?? "none"}`,
  ].join("\n");
}

export const viewCommand = buildCommand({
  docs: {
    brief: "View an issue alert rule",
    fullDescription: "View a single issue alert rule by ID or name.",
    examples: [
      {
        description:
          "View an issue alert rule by ID (organization and project auto-detected)",
        run: "alert issues view 12345",
      },
      {
        description: "View by ID in an explicit project",
        run: "alert issues view my-org/my-project/12345",
      },
      {
        description: "View by name",
        run: "alert issues view my-org/my-project/'Error Spike'",
      },
    ],
  },
  output: {
    human: formatIssueAlertView,
    jsonTransform: (data: IssueAlertViewResult, fields?: string[]) =>
      filterFieldsIfSet(
        {
          ...data.rule,
          org: data.target.org,
          project: data.target.project,
        },
        fields,
      ),
    schema: IssueAlertViewOutputSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        issueRuleParameter(usageHint, "Issue alert rule ID or name"),
      ],
    },
    flags: {
      web: {
        kind: "boolean",
        brief: "Open issue alert rules page in browser",
        default: false,
      },
    },
    aliases: { w: "web" },
  },
  async *func(
    this: SentryContext,
    flags: ViewFlags,
    ruleArg: AlertRuleArgument,
  ) {
    const { cwd } = this;
    const { ref, target: parsed } = await ruleArg.resolved;

    if (flags.web && parsed.type === "explicit") {
      await openInBrowser(
        buildIssueAlertsUrl(parsed.org, parsed.project),
        "issue alert rules",
      );
      return;
    }

    const { targets } = await resolveProjectBoundTargets(parsed, {
      cwd,
      usageHint: sentry`alert issues view <org>/<project>/<rule-id-or-name>`,
    });
    if (targets.length === 0) {
      throw new ContextError("Organization and project", usageHint());
    }

    if (flags.web) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- guarded by length check above
      const t = targets[0]!;
      await openInBrowser(
        buildIssueAlertsUrl(t.org, t.project),
        "issue alert rules",
      );
      return;
    }

    const result = await resolveIssueAlertRule(targets, ref, usageHint());
    yield new CommandOutput(result);
  },
});
