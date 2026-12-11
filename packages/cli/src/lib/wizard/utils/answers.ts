/**
 * Answers to wizard questions given as `sentry wizard` flags.
 *
 * Each yes/no question the wizards share has one flag here, named after what
 * it turns on: `--replay` answers yes and `--no-replay` answers no, in every
 * wizard that asks about Session Replay. A question whose flag is unset is
 * asked as before, so a run with flags for some questions still prompts for
 * the rest.
 *
 * `sentry wizard` builds its flags from {@link WIZARD_ANSWER_FLAGS} and
 * stores the parsed values with {@link setWizardAnswers} before a flow
 * starts, so a flow that hands over to another wizard, such as sourcemaps
 * redirecting to SvelteKit, keeps them. Flows ask these questions with `askFlagQuestion`
 * (`clack/index.ts`), which reads the answers through {@link answerOrAsk},
 * so a flow doesn't pass them along.
 */

import chalk from "chalk";
import { clack } from "./clack/prompts.js";

/** A yes/no wizard question and the flag that answers it. */
type WizardAnswerFlagSpec = {
  /** What the question turns on; the prompt shows it in bold */
  readonly label: string;
  /** The question, which contains {@link label} */
  readonly question: string;
  /** The integrations that ask it, when not most of them */
  readonly only?: string;
};

/**
 * The yes/no questions flags answer, in the order `--help` lists them. Each
 * question's wording lives only here: the prompt, the flag's help text and
 * the log line of an answered question are all built from it.
 */
export const WIZARD_ANSWER_FLAGS = {
  tracing: {
    label: "Tracing",
    question:
      "Do you want to enable Tracing to track the performance of your application?",
  },
  replay: {
    label: "Session Replay",
    question:
      "Do you want to enable Session Replay to get a video-like reproduction of errors during a user session?",
  },
  logs: {
    label: "Logs",
    question:
      "Do you want to enable Logs to send your application logs to Sentry?",
  },
  profiling: {
    label: "Profiling",
    question:
      "Do you want to enable Profiling to track application performance in detail?",
  },
  feedback: {
    label: "User Feedback Widget",
    question:
      "Do you want to enable the User Feedback Widget to collect feedback from your users?",
    only: "react-native",
  },
  "instrumentation-api": {
    label: "Instrumentation API",
    question:
      "Do you want to use the Instrumentation API for automatic tracing of loaders, actions, and middleware?",
    only: "react-router",
  },
  "example-page": {
    label: "example page",
    question:
      "Do you want to create an example page to test your Sentry setup?",
  },
  "example-component": {
    label: "example component",
    question:
      "Do you want to create an example component to test your Sentry setup?",
    only: "angular, nuxt",
  },
  "pod-install": {
    label: "pod install",
    question: "Do you want to run pod install now?",
    only: "react-native",
  },
  "update-packages": {
    label: "update",
    question:
      "Do you want to update Sentry packages that are already installed to the latest version?",
  },
  "run-formatters": {
    label: "formatters",
    question:
      "Do you want to run your project's formatters (Prettier, Biome) on the changed files?",
  },
  mcp: {
    label: "MCP server configuration",
    question:
      "Do you want to add a project-scoped MCP server configuration for the Sentry MCP?",
  },
} as const satisfies Record<string, WizardAnswerFlagSpec>;

/** The name of a flag that answers a wizard question. */
export type WizardAnswerFlag = keyof typeof WIZARD_ANSWER_FLAGS;

/** The wizard questions answered by flags; unset means ask. */
export type WizardAnswers = Partial<Record<WizardAnswerFlag, boolean>>;

/** Every flag that answers a wizard question. */
export const WIZARD_ANSWER_FLAG_NAMES = Object.keys(
  WIZARD_ANSWER_FLAGS,
) as WizardAnswerFlag[];

let answers: WizardAnswers = {};

/**
 * Store the answers of this run, replacing those of an earlier one. Called
 * once by `sentry wizard` before the flow starts.
 */
export function setWizardAnswers(value: WizardAnswers): void {
  answers = { ...value };
}

/** The question `flag` answers, as the prompt shows it. */
export function answerFlagQuestion(flag: WizardAnswerFlag): string {
  const { label, question } = WIZARD_ANSWER_FLAGS[flag];
  return question.replace(label, chalk.bold(label));
}

/** The help text of `flag`. */
export function answerFlagBrief(flag: WizardAnswerFlag): string {
  const spec: WizardAnswerFlagSpec = WIZARD_ANSWER_FLAGS[flag];
  const only = spec.only ? ` (${spec.only} only)` : "";
  return `Answer yes to "${spec.question}" instead of asking; --no-${flag} answers no${only}`;
}

/**
 * The answer `flag` gives, logged so the run's output still shows it, or
 * else what `ask` returns.
 *
 * @param ask - Asks the question the flag answers
 */
export async function answerOrAsk(
  flag: WizardAnswerFlag,
  ask: () => Promise<boolean>,
): Promise<boolean> {
  const answer = answers[flag];
  if (answer === undefined) {
    return await ask();
  }
  const { label } = WIZARD_ANSWER_FLAGS[flag];
  clack.log.info(
    `${label}: ${answer ? "yes" : "no"} (--${answer ? "" : "no-"}${flag})`,
  );
  return answer;
}
