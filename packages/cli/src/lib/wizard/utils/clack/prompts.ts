/**
 * The `@clack/prompts` functions the setup wizards use, gathered on one
 * object so the ported flows keep their `clack.log.info(…)` call sites.
 *
 * The wizards run only under `sentry wizard`, whose chunk loads on demand, so
 * importing clack here does not reach other commands or the completion bundle.
 *
 * `rawOutput` prints text the user copies as-is (code snippets, tokens):
 * outside clack's gutter, so nothing gets prefixed to the copied lines.
 *
 * Each member is a getter, so a test that mocks `@clack/prompts` with only
 * the functions its code path calls (as the sentry-wizard tests do) still
 * loads this module.
 *
 * The question prompts stop the wizard with exit code 1 when stdin ends
 * before they are answered; see {@link withRequiredInput}.
 */

import {
  cancel,
  confirm,
  intro,
  isCancel,
  log,
  multiselect,
  note,
  outro,
  select,
  spinner,
  text,
} from "@clack/prompts";
import { sentry } from "../../../app-identity.js";
import { WizardExitError } from "../../../errors.js";
import { Sentry } from "../../telemetry.js";

/** Shows the terminal cursor, which a prompt hides while it waits. */
const SHOW_CURSOR = "\u001B[?25h";

/** Print `value` to stdout on its own lines, outside clack's gutter. */
function rawOutput(value: string): void {
  process.stdout.write(`${value}\n`);
}

/**
 * Wrap a clack prompt so the wizard stops with exit code 1 when the prompt
 * needs an answer but stdin ends before one arrives.
 *
 * Clack doesn't handle the end of its input: the prompt's promise never
 * settles, Node's event loop empties, and the process exits 0, as if the
 * wizard had finished. That happens when the wizard runs without a terminal
 * (`< /dev/null`, a closed pipe, a coding agent's shell) and reaches a
 * question that no flag or argument answered. Input that is piped and still
 * open, such as the wizard e2e tests' answers, keeps working.
 */
function withRequiredInput<F extends (...args: never[]) => Promise<unknown>>(
  prompt: F,
): F {
  const wrapped = (...args: Parameters<F>): Promise<unknown> => {
    const { stdin } = process;
    // A prompt mocked in a test may return a plain value.
    const answer = Promise.resolve(prompt(...args));
    let answered = false;
    const markAnswered = () => {
      answered = true;
    };
    answer.then(markAnswered, markAnswered);

    let onEnd: (() => void) | undefined;
    const inputEnded = new Promise<never>((_, reject) => {
      const fail = () => {
        if (answered) {
          return;
        }
        if (process.stdout.isTTY) {
          process.stdout.write(SHOW_CURSOR);
        }
        cancel(
          `The wizard needs an answer to this question, but its input ended. Run ${sentry`wizard`} in an interactive terminal, or pass the answer as a flag where ${sentry`wizard --help`} lists one.`,
        );
        Sentry.setTag("wizard.outcome", "no-input");
        reject(new WizardExitError(1));
      };
      // When the last answer and the end of the input arrive in the same
      // read, the stream emits `end` before the prompt's promise callbacks
      // run. Decide after them, so an answered prompt doesn't fail.
      onEnd = () => {
        setImmediate(fail);
      };
      if (stdin.readableEnded) {
        onEnd();
      } else {
        stdin.once("end", onEnd);
      }
    });
    return Promise.race([answer, inputEnded]).finally(() => {
      if (onEnd) {
        stdin.off("end", onEnd);
      }
    });
  };
  return wrapped as F;
}

/** The clack prompts and log helpers the wizards call. */
export const clack = {
  get cancel() {
    return cancel;
  },
  get confirm() {
    return withRequiredInput(confirm);
  },
  get intro() {
    return intro;
  },
  get isCancel() {
    return isCancel;
  },
  get log() {
    return log;
  },
  get multiselect() {
    return withRequiredInput(multiselect);
  },
  get note() {
    return note;
  },
  get outro() {
    return outro;
  },
  rawOutput,
  get select() {
    return withRequiredInput(select);
  },
  get spinner() {
    return spinner;
  },
  get text() {
    return withRequiredInput(text);
  },
};
