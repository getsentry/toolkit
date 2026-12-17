/**
 * Human output of the `sentry integration` commands.
 */

import { inlineCode, text } from "@sentry/toolkit-core/markdown";
import type { IntegrationAddOutput } from "../../output-schemas/integration.js";
import { sentry } from "../app-identity.js";
import { renderMarkdown } from "./markdown.js";

/** Say how an `integration add` run ended, and what to do when it failed. */
export function formatIntegrationAdd(result: IntegrationAddOutput): string {
  const org = `the Sentry organization **${text(result.org)}**`;
  const requested = `GitHub account ${inlineCode(result.githubOrg)}`;
  const detail = result.detail ? ` ${text(result.detail)}` : "";
  const rerun = inlineCode(
    sentry`integration add github ${result.org}/ --github-org ${result.githubOrg}`,
  );
  switch (result.status) {
    case "completed": {
      const account = result.githubAccount
        ? `GitHub account ${inlineCode(result.githubAccount)}`
        : requested;
      return renderMarkdown(
        `Connected the ${account} to ${org} (integration id ${result.integrationId ?? "unknown"}).`,
      );
    }
    case "denied":
      return renderMarkdown(
        `The ${requested} was not connected to ${org}: the request was denied in the browser.${detail}`,
      );
    case "needs_owner_approval":
      return renderMarkdown(
        `The ${requested} is not connected to ${org} yet: one of its owners has to approve the request.${detail}\n\n` +
          `1. Ask an owner of ${inlineCode(result.githubOrg)} to approve the Sentry app request on GitHub.\n` +
          `2. Then run ${rerun} again, and have someone who owns that GitHub account approve it in the browser.`,
      );
    case "failed":
      return renderMarkdown(
        `The install of the ${requested} on ${org} did not finish.${detail}\n\n` +
          `Check ${inlineCode(sentry`integration list ${result.org}/ --fresh`)} in case it was connected. If not, run ${rerun} to try again.`,
      );
    case "expired":
      return renderMarkdown(
        `The link to connect the ${requested} to ${org} expired before the install was finished.${detail}\n\n` +
          `Check ${inlineCode(sentry`integration list ${result.org}/ --fresh`)} in case it was connected. If not, run ${rerun} for a new link.`,
      );
  }
}
