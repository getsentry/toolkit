/**
 * Answers to wizard questions given as `sentry wizard` flags.
 *
 * Each yes/no question the wizards share has one flag here, named after what
 * it turns on: `--replay` answers yes and `--no-replay` answers no, in every
 * wizard that asks about Session Replay. A question whose flag is unset is
 * asked as before, so a run with flags for some questions still prompts for
 * the rest.
 *
 * `sentry wizard` builds its flags from {@link WIZARD_ANSWER_FLAGS}, and
 * {@link runWizard} stores the parsed values with {@link setWizardAnswers}
 * before a flow starts. The shared prompt helpers then read them through
 * {@link answerOrAsk}, so a flow doesn't pass them along.
 */

import { clack } from "./clack/prompts.js";

/** A flag that answers a wizard question. */
type WizardAnswerFlagSpec = {
  /** What the question turns on, as the wizard's log names it */
  readonly label: string;
  /** Help text of the flag, naming its `--no-` form too */
  readonly brief: string;
};

/** The flags that answer wizard questions, in the order `--help` lists them. */
export const WIZARD_ANSWER_FLAGS = {
  tracing: {
    label: "Tracing",
    brief: "Turn tracing on (--no-tracing: off) instead of asking",
  },
  replay: {
    label: "Session Replay",
    brief: "Turn Session Replay on (--no-replay: off) instead of asking",
  },
  logs: {
    label: "Logs",
    brief: "Turn Logs on (--no-logs: off) instead of asking",
  },
  profiling: {
    label: "Profiling",
    brief: "Turn profiling on (--no-profiling: off) instead of asking",
  },
  "instrumentation-api": {
    label: "Instrumentation API",
    brief:
      "Trace loaders, actions and middleware with the Instrumentation API (--no-instrumentation-api: don't) instead of asking (reactRouter only)",
  },
  example: {
    label: "Example page or component",
    brief:
      "Create an example page or component that sends a test error (--no-example: don't) instead of asking",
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
 * once by {@link runWizard} before the flow starts.
 */
export function setWizardAnswers(value: WizardAnswers): void {
  answers = { ...value };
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
