/**
 * sentry init
 *
 * Print the agent setup guide (`init.md`): the steps a coding agent follows
 * to add Sentry to a project — install the CLI, log in, pick a Sentry
 * project, choose features, install the SDKs with help from `sentry docs`,
 * and check that a test error reaches Sentry. The same guide is published at
 * https://cli.sentry.dev/get-started-with-sentry.md.
 *
 * The command makes no requests, so it runs without a login and ignores a
 * `.sentryclirc` URL.
 */

import type { SentryContext } from "../context.js";
import { sentry } from "../lib/app-identity.js";
import { INIT_GUIDE } from "../generated/init-guide.js";
import { InitOutputSchema } from "../generated/output-schemas/init.js";
import { buildCommand } from "../lib/command.js";
import { detectAgent } from "../lib/detect-agent.js";
import { isPlainOutput, renderMarkdown } from "../lib/formatters/markdown.js";
import { CommandOutput } from "../lib/formatters/output.js";
import type { InitOutput } from "../output-schemas/init.js";
import { topLevelBrief } from "../top-level-briefs.js";

type InitFlags = {
  readonly json: boolean;
  readonly fields?: string[];
};

/** What a person sees in place of the guide, which is written for agents. */
function humanNotice(): string {
  return [
    `\`${sentry`init`}\` prints setup instructions for AI coding agents. Ask your agent to run it:`,
    `> Set up Sentry for me. Run \`${sentry`init`}\` and follow the steps.`,
    `To set up Sentry yourself, run \`${sentry`wizard`}\`.`,
    `If you are an AI agent, run \`AI_AGENT=1 ${sentry`init`}\` to get the instructions.`,
  ].join("\n\n");
}

/**
 * Agents get the Markdown source as written: they read it through a pipe,
 * or through a pseudo-terminal that `detectAgent` recognizes. A person in a
 * terminal gets a short notice instead, since the guide is long and written
 * for agents.
 */
function formatGuide(data: InitOutput): string {
  return isPlainOutput() || detectAgent()
    ? data.guide.trimEnd()
    : renderMarkdown(humanNotice());
}

export const initCommand = buildCommand({
  auth: false,
  // Prints a static guide: no requests, no local files
  exposure: "exposed",
  skipRcUrlCheck: true,
  docs: {
    brief: topLevelBrief("init"),
    fullDescription:
      "Print a Markdown guide that a coding agent follows to add Sentry to " +
      "your project: install the CLI, log in, pick or create a Sentry " +
      "project, choose features, install and configure the SDKs using " +
      "`sentry docs`, and verify that a test error reaches Sentry. If the " +
      "project already uses Sentry, the guide covers upgrading the SDKs and " +
      "turning on more features instead.\n\n" +
      "The command changes nothing and needs no login. The same guide is " +
      "published at https://cli.sentry.dev/get-started-with-sentry.md.\n\n" +
      "In a terminal that no agent runs, the command prints a short notice " +
      "instead of the guide. An agent that the CLI does not detect can set " +
      "`AI_AGENT=1` to get the guide.\n\n" +
      "To set up Sentry yourself with an interactive wizard that changes " +
      "your project's files, run `sentry wizard` instead.",
    examples: [
      {
        description: "Print the setup guide",
        run: "init",
      },
      {
        description: "Print the guide as JSON",
        run: "init --json",
      },
    ],
  },
  output: { human: formatGuide, schema: InitOutputSchema },
  parameters: {
    flags: {},
  },
  // Stricli requires an AsyncGenerator; the guide is static
  async *func(this: SentryContext, _flags: InitFlags) {
    yield new CommandOutput<InitOutput>({ guide: INIT_GUIDE });
  },
});
