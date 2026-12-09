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
 * The object spreads clack's exports instead of naming each one, and the
 * question prompts look up their clack function when called. So a test that
 * mocks `@clack/prompts` with only the functions its code path calls (as the
 * tests ported from sentry-wizard do) still loads this module: Vitest throws
 * when code reads an export the mock doesn't define, and a spread reads only
 * the ones it defines.
 *
 * Each question prompt takes an `id`, which its type requires. A question
 * that a `sentry wizard` flag or its `--answers` file answered is not asked:
 * the prompt logs the answer and returns it (`answers.ts`). The question
 * prompts stop the wizard with exit code 1 when stdin ends before they are
 * answered; see {@link withRequiredInput}. `script/generate.ts
 * wizard-questions` lists every question from these ids.
 */

// oxlint-disable-next-line sentry-cli/no-namespace-import -- spread into `clack` so tests can mock only the prompts they use
import * as clackPrompts from "@clack/prompts";
import type {
  ConfirmOptions,
  MultiSelectOptions,
  SelectOptions,
  TextOptions,
} from "@clack/prompts";
import { sentry } from "../../../app-identity.js";
import { WizardExitError } from "../../../errors.js";
import { Sentry } from "../../telemetry.js";
import {
  givenAnswer,
  howToAnswer,
  type QuestionPrompt,
  type WizardQuestionId,
} from "../answers.js";

/** Shows the terminal cursor, which a prompt hides while it waits. */
const SHOW_CURSOR = "\u001B[?25h";

/** The id that names a question, which flags and `--answers` answer. */
type QuestionId = {
  /** Kebab-case, unique to the question: the flag and `--answers` key */
  id: WizardQuestionId;
};

/** The question prompts, each taking the id of its question. */
type QuestionPrompts = {
  confirm: (opts: ConfirmOptions & QuestionId) => Promise<boolean | symbol>;
  multiselect: <Value>(
    opts: MultiSelectOptions<Value> & QuestionId,
  ) => Promise<Value[] | symbol>;
  select: <Value>(
    opts: SelectOptions<Value> & QuestionId,
  ) => Promise<Value | symbol>;
  text: (opts: TextOptions & QuestionId) => Promise<string | symbol>;
};

/** Print `value` to stdout on its own lines, outside clack's gutter. */
function rawOutput(value: string): void {
  process.stdout.write(`${value}\n`);
}

/**
 * Clack's `name` prompt, which stops the wizard with exit code 1 when the
 * prompt needs an answer but stdin ends before one arrives.
 *
 * Clack doesn't handle the end of its input: the prompt's promise never
 * settles, Node's event loop empties, and the process exits 0, as if the
 * wizard had finished. That happens when the wizard runs without a terminal
 * (`< /dev/null`, a closed pipe, a coding agent's shell) and reaches a
 * question that no flag or argument answered. Input that is piped and still
 * open, such as the wizard e2e tests' answers, keeps working.
 */
function withRequiredInput<K extends QuestionPrompt>(
  name: K,
): QuestionPrompts[K] {
  const wrapped = ({ id, ...opts }: QuestionId): Promise<unknown> => {
    const { stdin } = process;
    // A prompt mocked in a test may return a plain value.
    const prompt = clackPrompts[name] as (promptOpts: unknown) => unknown;
    const answer = Promise.resolve(prompt(opts));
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
        clackPrompts.cancel(
          `The wizard needs an answer to this question (${JSON.stringify(id)}), but its input ended. Run ${sentry`wizard`} in an interactive terminal, or ${howToAnswer(id)}.`,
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
  return wrapped as QuestionPrompts[K];
}

/**
 * The question prompts as the terminal asks them, before any flag or
 * `--answers` file answers them. A test that stands in for the person at
 * the terminal stubs these; a stub of `clack.select` would skip the answers.
 */
export const terminal: QuestionPrompts = {
  confirm: withRequiredInput("confirm"),
  multiselect: withRequiredInput("multiselect"),
  select: withRequiredInput("select"),
  text: withRequiredInput("text"),
};

/**
 * Clack's `name` prompt that returns the given answer to its question,
 * logged so the run's output still shows it, instead of asking.
 */
function answeredOrAsked<K extends QuestionPrompt>(
  name: K,
): QuestionPrompts[K] {
  const ask = async (
    opts: Parameters<QuestionPrompts[K]>[0],
  ): Promise<unknown> => {
    const given = givenAnswer(name, opts);
    if (!given) {
      return await (terminal[name] as (o: typeof opts) => Promise<unknown>)(
        opts,
      );
    }
    clackPrompts.log.info(given.line);
    return given.value;
  };
  return ask as QuestionPrompts[K];
}

/** The clack prompts and log helpers the wizards call. */
export const clack = {
  ...clackPrompts,
  confirm: answeredOrAsked("confirm"),
  multiselect: answeredOrAsked("multiselect"),
  select: answeredOrAsked("select"),
  text: answeredOrAsked("text"),
  rawOutput,
};
