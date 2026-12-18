/**
 * sentry dashboard restore
 *
 * Restore a dashboard to a previous revision.
 */

import { tableCell } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { restoreDashboardRevision } from "../../lib/api-client.js";
import { buildCommand } from "../../lib/command.js";
import { ValidationError } from "../../lib/errors.js";
import { colorTag } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { formatRelativeTime } from "../../lib/formatters/time-utils.js";
import { withProgress } from "../../lib/polling.js";
import { buildDashboardUrl } from "../../lib/sentry-web-urls.js";
import { DashboardRestoreOutputSchema } from "../../generated/output-schemas/dashboard.js";
import type { DashboardRestoreOutput } from "../../output-schemas/dashboard.js";
import {
  type BoundArguments,
  boundArguments,
  formatArgs,
  type PositionalArg,
} from "../../lib/positional-parse.js";
import { DASHBOARD_TARGET } from "../../lib/completion-target.js";
import {
  type DashboardInput,
  parseDashboardInput,
  resolveDashboardInput,
  type ResolvedDashboard,
} from "./arguments.js";
import { withDashboardErrors } from "./resolve.js";
import { sentry } from "../../lib/app-identity.js";

type RestoreFlags = {
  readonly json: boolean;
  readonly fields?: string[];
};

const RESTORE_ARGS = [
  { name: "org/project", optional: true },
  { name: "dashboard" },
  { name: "revision" },
] as const satisfies readonly PositionalArg[];
const usageHint = () => sentry`dashboard restore ${formatArgs(RESTORE_ARGS)}`;

/** `dashboard restore` arguments: the dashboard, then the revision ID. */
type RestoreInput = DashboardInput & { readonly revision: string };

/**
 * Parse `[<org/project>] <dashboard> <revision>`: the last argument is the
 * revision ID, and the ones before it name the dashboard.
 *
 * @throws {ValidationError} When the revision or the dashboard is missing
 */
function parseRestoreInput(args: readonly string[]): RestoreInput {
  const revision = args.at(-1)?.trim();
  if (args.length < 2 || !revision) {
    throw new ValidationError(
      "Pass the dashboard, then the revision ID to restore.\n\n" +
        `Usage: ${usageHint()}`,
      "revision",
    );
  }
  return {
    ...parseDashboardInput(args.slice(0, -1), usageHint()),
    revision,
  };
}

type RestoreResult = DashboardRestoreOutput;

function formatRestoreHuman(result: RestoreResult): string {
  const d = result.dashboard;
  const url = buildDashboardUrl(result.orgSlug, d.id);
  const widgetCount = d.widgets?.length ?? 0;
  const created = formatRelativeTime(d.dateCreated);

  return (
    `Restored dashboard **${tableCell(d.title)}** to revision ${result.revisionId}.\n\n` +
    "| Field | Value |\n" +
    "|-------|-------|\n" +
    `| ID | ${d.id} |\n` +
    `| Title | ${tableCell(d.title)} |\n` +
    `| Widgets | ${widgetCount} |\n` +
    `| Created | ${created} |\n` +
    `| URL | ${colorTag("muted", url)} |`
  );
}

export const restoreCommand = buildCommand({
  docs: {
    brief: "Restore a dashboard revision",
    fullDescription:
      "Restore a Sentry dashboard to a previous revision.\n\n" +
      "Use `sentry dashboard revisions` to list available revisions first.",
    examples: [
      {
        description: "Restore by dashboard title and revision number",
        run: "dashboard restore 'Frontend Performance' 3",
      },
      {
        description: "Restore by dashboard ID",
        run: "dashboard restore 12345 42",
      },
      {
        description: "Pass the organization explicitly",
        run: "dashboard restore my-org/ 12345 42",
      },
      {
        description: "Output the restored dashboard as JSON",
        run: "dashboard restore 12345 42 --json",
      },
    ],
  },
  output: {
    human: formatRestoreHuman,
    schema: DashboardRestoreOutputSchema,
  },
  parameters: {
    positional: boundArguments({
      args: RESTORE_ARGS,
      brief: "[<org/project>] <dashboard-id-or-title>, then the revision ID",
      kind: DASHBOARD_TARGET,
      parse: parseRestoreInput,
      resolve: (input: RestoreInput, context: SentryContext) =>
        resolveDashboardInput(input, context.cwd, usageHint()),
    }),
    flags: {},
  },
  async *func(
    this: SentryContext,
    flags: RestoreFlags,
    target: BoundArguments<RestoreInput, ResolvedDashboard>,
  ) {
    const { orgSlug, dashboardId } = await target.resolved;
    const { revision } = target.parsed;

    const dashboard = await withDashboardErrors(
      {
        orgSlug,
        dashboardId,
        operation: "update",
      },
      () =>
        withProgress(
          {
            message: `Restoring revision ${revision}...`,
            json: flags.json,
          },
          () => restoreDashboardRevision(orgSlug, dashboardId, revision),
        ),
    );

    const outputData: RestoreResult = {
      dashboard,
      orgSlug,
      revisionId: revision,
    };
    yield new CommandOutput(outputData);

    const url = buildDashboardUrl(orgSlug, dashboardId);
    return {
      hint: `Dashboard restored. View: ${url}`,
    };
  },
});
