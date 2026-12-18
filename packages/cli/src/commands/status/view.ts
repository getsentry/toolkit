/**
 * sentry status view
 *
 * Report the current status of Sentry's services by querying the public
 * Statuspage backend at https://status.sentry.io. Useful when the Sentry API
 * is degraded and you want to know whether the problem is on Sentry's side.
 */

import type { SentryContext } from "../../context.js";
import { StatusShowOutputSchema } from "../../generated/output-schemas/status.js";
import {
  fetchSentryStatus,
  SENTRY_STATUS_PAGE_URL,
} from "../../lib/api/status-page.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { parseUrl } from "../../lib/completion-target.js";
import { formatSentryStatus } from "../../lib/formatters/human.js";
import { CommandOutput } from "../../lib/formatters/output.js";

type ViewFlags = {
  readonly json: boolean;
  readonly url: string;
  readonly fields?: string[];
};

export const viewCommand = buildCommand({
  // Checking the public status page requires no Sentry credentials.
  auth: false,
  docs: {
    brief: "View Sentry service status",
    fullDescription:
      "Report the current status of Sentry's services using the public " +
      "status page (https://status.sentry.io) as the backend.\n\n" +
      "This works even when the Sentry API is degraded or unreachable, so " +
      "you can tell whether an issue is on Sentry's side. Point `--url` at a " +
      "different Statuspage instance to check a self-hosted or regional page.",
    examples: [
      {
        description: "Show the current status of Sentry's services",
        run: "status",
      },
      {
        description: "Get machine-readable status (useful in scripts)",
        run: "status --json",
      },
      {
        description:
          "Check a self-hosted or regional status page (Statuspage CNAME)",
        run: "status --url https://status.acme.com",
      },
    ],
  },
  output: { human: formatSentryStatus, schema: StatusShowOutputSchema },
  parameters: {
    flags: {
      url: {
        kind: "parsed",
        parse: parseUrl,
        brief: "Status page base URL to query",
        default: SENTRY_STATUS_PAGE_URL,
      },
    },
  },
  async *func(this: SentryContext, flags: ViewFlags) {
    const status = await fetchSentryStatus(flags.url);
    yield new CommandOutput(status);

    if (status.indicator !== "none") {
      return {
        hint: `Run \`${sentry`status`}\` again to refresh, or open ${status.url}`,
      };
    }
    return;
  },
});
