/**
 * Human output of the `sentry integration` commands.
 */

import { inlineCode, text } from "@sentry/toolkit-core/markdown";
import type { IntegrationAddOutput } from "../../output-schemas/integration.js";
import { sentry } from "../app-identity.js";
import { renderMarkdown } from "./markdown.js";

/** Markdown pieces the outcomes are written with. */
type OutcomeParts = {
  /** The GitHub account the command named */
  account: string;
  org: string;
  /** What was connected, and its integration ID */
  connected: string;
  /** What to do when the result may still have connected GitHub */
  checkFirst: string;
  rerun: string;
};

/** How an install ended, then what to do about it. Sentry's reason goes between them. */
const OUTCOMES: Record<
  IntegrationAddOutput["status"],
  (parts: OutcomeParts) => { ended: string; next?: string }
> = {
  completed: ({ connected, org }) => ({
    ended: `Connected GitHub account ${connected} to ${org}.`,
  }),
  denied: ({ account, org }) => ({
    ended: `GitHub account ${account} was not connected to ${org}: the request was denied in the browser.`,
  }),
  needs_owner_approval: ({ account, org, rerun }) => ({
    ended: `GitHub account ${account} is not connected to ${org} yet: one of its owners has to approve the request.`,
    next:
      `1. Ask an owner of ${account} to approve the Sentry app request on GitHub.\n` +
      `2. Then run ${rerun} again, and have someone who owns that GitHub account approve it in the browser.`,
  }),
  failed: ({ account, org, checkFirst, rerun }) => ({
    ended: `The install of GitHub account ${account} on ${org} did not finish.`,
    next: `${checkFirst} If not, run ${rerun} to try again.`,
  }),
  expired: ({ account, org, checkFirst, rerun }) => ({
    ended: `The link to connect GitHub account ${account} to ${org} expired before the install was finished.`,
    next: `${checkFirst} If not, run ${rerun} for a new link.`,
  }),
};

/** Say how an `integration add` run ended, and what to do when it failed. */
export function formatIntegrationAdd(result: IntegrationAddOutput): string {
  const { ended, next } = OUTCOMES[result.status]({
    account: inlineCode(result.account),
    org: `the Sentry organization **${text(result.org)}**`,
    connected: `${inlineCode(result.connectedAccount ?? result.account)} (integration id ${result.integrationId ?? "unknown"})`,
    checkFirst: `Check ${inlineCode(sentry`integration list ${result.org}/ --fresh`)} in case it was connected.`,
    rerun: inlineCode(
      sentry`integration add github ${result.org}/ ${result.account}`,
    ),
  });
  const detail = result.detail ? ` ${text(result.detail)}` : "";
  return renderMarkdown(`${ended}${detail}${next ? `\n\n${next}` : ""}`);
}
