import type { SentryContext } from "../../../context.js";
import { MetricAlertViewOutputSchema } from "../../../generated/output-schemas/alert.js";
import {
  getIssueAlertWorkflowDocument,
  getMetricAlertRule,
} from "../../../lib/api-client.js";
import { openInBrowser } from "../../../lib/browser.js";
import { buildCommand } from "../../../lib/command.js";
import { ApiError } from "../../../lib/errors.js";
import { mapBounded } from "../../../lib/fan-out.js";
import { ORG_FANOUT_CONCURRENCY } from "../../../lib/api/infrastructure.js";
import {
  formatMetricAlertView,
  type MetricAlertViewResult,
} from "../../../lib/formatters/alerts.js";
import { filterFieldsIfSet } from "../../../lib/formatters/json.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import { resolveOrgOnlyTarget } from "../../../lib/resolve-target.js";
import { buildMetricAlertsUrl } from "../../../lib/sentry-web-urls.js";
import { isAllDigits } from "../../../lib/utils.js";
import type { AlertRuleArgument } from "../arguments.js";
import { metricRuleParameter, resolveMetricAlertRule } from "./rule-resolve.js";
import { sentry } from "../../../lib/app-identity.js";

const usageHint = () => sentry`alert metrics view <org>/<rule-id-or-name>`;

type ViewFlags = {
  readonly web: boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

export const viewCommand = buildCommand({
  docs: {
    brief: "View a metric alert rule",
    fullDescription:
      "View a metric alert rule by ID or name, including detection settings, " +
      "threshold conditions, and linked notification workflows.\n\n" +
      "JSON preserves native config, conditionGroup, workflowIds, and workflow " +
      "documents. Workflows that cannot be read (403/404) are listed in " +
      "workflowErrors. This shows current configuration, not delivery history.",
    examples: [
      {
        description:
          "View a metric alert rule by ID (organization auto-detected)",
        run: "alert metrics view 12345",
      },
      {
        description: "View by ID in an explicit organization",
        run: "alert metrics view my-org/12345",
      },
      {
        description: "View by name",
        run: "alert metrics view my-org/'P95 latency alert'",
      },
      {
        description: "Inspect native thresholds and notification workflows",
        run: "alert metrics view my-org/12345 --json",
      },
    ],
  },
  output: {
    human: formatMetricAlertView,
    jsonTransform: (data: MetricAlertViewResult, fields?: string[]) =>
      filterFieldsIfSet(
        {
          ...data.rule,
          org: data.orgSlug,
          workflows: data.workflows,
          workflowErrors: data.workflowErrors,
        },
        fields,
      ),
    schema: MetricAlertViewOutputSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        metricRuleParameter(usageHint, "Metric alert rule ID or name"),
      ],
    },
    flags: {
      web: {
        kind: "boolean",
        brief: "Open metric alert rules page in browser",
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

    if (flags.web && parsed.type === "org-all") {
      await openInBrowser(
        buildMetricAlertsUrl(parsed.org),
        "metric alert rules",
      );
      return;
    }

    const org = await resolveOrgOnlyTarget(parsed, cwd, "alert metrics view");

    if (flags.web) {
      await openInBrowser(buildMetricAlertsUrl(org), "metric alert rules");
      return;
    }

    const result = await resolveMetricAlertRule([org], ref, usageHint());
    // Name resolution uses the compact list projection; inspect the detail
    // document so it has the same conditions and links as an ID lookup.
    const rule = isAllDigits(ref)
      ? result.rule
      : await getMetricAlertRule(result.orgSlug, result.rule.id);
    const data: MetricAlertViewResult = {
      orgSlug: result.orgSlug,
      rule,
      workflows: [],
      workflowErrors: [],
    };
    const lookups = await mapBounded(
      new Set(rule.workflowIds ?? []),
      async (id) => {
        try {
          return {
            workflow: await getIssueAlertWorkflowDocument(result.orgSlug, id),
          };
        } catch (error) {
          // A missing or inaccessible link must not hide the readable detector
          // or be mistaken for an alert with no notification configuration.
          if (
            error instanceof ApiError &&
            (error.status === 403 || error.status === 404)
          ) {
            return { error: { id, status: error.status } };
          }
          throw error;
        }
      },
      ORG_FANOUT_CONCURRENCY,
    );
    for (const lookup of lookups) {
      if ("workflow" in lookup) {
        data.workflows.push(lookup.workflow);
      } else {
        data.workflowErrors.push(lookup.error);
      }
    }
    yield new CommandOutput(data);
  },
});
