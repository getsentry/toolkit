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
 *
 * A step only a person at a terminal can do, such as pasting a snippet or
 * copying to the clipboard, is not a question: `clack.atTerminal` asks it
 * without an id, so it has no flag or `--answers` key. Without a terminal,
 * it isn't asked; its follow-up is logged instead. Clack's other prompts,
 * such as `password`, are left off `clack`, so every question has an id.
 *
 * Under `sentry wizard --json` (`json-output.ts`), the log helpers, intro,
 * outro, notes, spinners and `rawOutput` write records instead, and a
 * question nothing answered writes its `question` record and stops the
 * wizard with exit code 1. Nothing is asked, and nothing else reaches
 * stdout.
 */

import { isatty } from "node:tty";
import { stripVTControlCharacters } from "node:util";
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
  describeQuestion,
  givenAnswer,
  howToAnswer,
  type QuestionPrompt,
  type WizardQuestionId,
} from "../answers.js";
import type { WizardRecord } from "../../../../output-schemas/wizard.js";
import { stopAtQuestion, wizardRecordSink } from "../json-output.js";

/** Shows the terminal cursor, which a prompt hides while it waits. */
const SHOW_CURSOR = "\u001B[?25h";

/** The id that names a question, which flags and `--answers` answer. */
type QuestionId = {
  /** Kebab-case, unique to the question: the flag and `--answers` key */
  id: WizardQuestionId;
};

/**
 * An answer the wizard found in the project, such as CI config files for
 * "Are you using CI?", used when no flag or `--answers` file answered the
 * question, instead of asking.
 */
type Inferred<Answer> = {
  inferred?: { value: Answer; because: string } | undefined;
};

/** The question prompts, each taking the id of its question. */
type QuestionPrompts = {
  confirm: (
    opts: ConfirmOptions & QuestionId & Inferred<boolean>,
  ) => Promise<boolean | symbol>;
  multiselect: <Value>(
    opts: MultiSelectOptions<Value> & QuestionId,
  ) => Promise<Value[] | symbol>;
  select: <Value>(
    opts: SelectOptions<Value> & QuestionId & Inferred<Value>,
  ) => Promise<Value | symbol>;
  text: (opts: TextOptions & QuestionId) => Promise<string | symbol>;
};

/** A step only a person at a terminal can do, asked without an id. */
type AtTerminal = {
  /**
   * The step for the person to do after the run, logged instead of asking
   * when nobody is at a terminal
   */
  followUp?: string;
};

/** `text` without the colors of a terminal, for a record. */
const plain = (text = "") => stripVTControlCharacters(text);

/**
 * Print `value` to stdout on its own lines, outside clack's gutter, or
 * write it as a `snippet` record.
 */
function rawOutput(value: string): void {
  const record = wizardRecordSink();
  if (!record) {
    process.stdout.write(`${value}\n`);
  } else if (value.trim()) {
    record({ type: "snippet", text: plain(value) });
  }
}

type Sink = NonNullable<ReturnType<typeof wizardRecordSink>>;
type LogLevel = Extract<WizardRecord, { type: "log" }>["level"];

/**
 * Clack's output helper `name`, or under `--json` one that writes the
 * record `toRecord` makes of its arguments.
 */
function recordedOr<K extends "intro" | "outro" | "note" | "cancel">(
  name: K,
  toRecord: (...args: Parameters<(typeof clackPrompts)[K]>) => WizardRecord,
): (...args: Parameters<(typeof clackPrompts)[K]>) => void {
  return (...args) => {
    const record = wizardRecordSink();
    if (record) {
      record(toRecord(...args));
    } else {
      (clackPrompts[name] as (...a: typeof args) => void)(...args);
    }
  };
}

/** `clack.log` under `--json`: each line a `log` record, a step a `step` one. */
function recordLog(record: Sink) {
  const line = (level: LogLevel) => (message?: string) =>
    record({ type: "log", level, message: plain(message) });
  return {
    message: line("message"),
    info: line("info"),
    success: line("success"),
    step: (message: string) =>
      record({ type: "step", message: plain(message) }),
    warn: line("warn"),
    warning: line("warn"),
    error: line("error"),
  };
}

/** Clack's log helpers, or under `--json` ones that write records. */
function log(): typeof clackPrompts.log {
  const record = wizardRecordSink();
  return record ? recordLog(record) : clackPrompts.log;
}

/** Clack's spinner, or under `--json` one that writes its start and end. */
function spinner(
  ...args: Parameters<typeof clackPrompts.spinner>
): ReturnType<typeof clackPrompts.spinner> {
  const record = wizardRecordSink();
  if (!record) {
    return clackPrompts.spinner(...args);
  }
  const step = (message?: string) => {
    if (message) {
      record({ type: "step", message: plain(message) });
    }
  };
  return {
    start: step,
    message: step,
    // Clack's codes: 0 done, 1 cancelled, 2 failed.
    stop: (message?: string, code = 0) => {
      if (message) {
        record({
          type: "log",
          level: code === 0 ? "success" : "error",
          message: plain(message),
        });
      }
    },
  };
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
  const wrapped = ({
    id,
    inferred: _inferred,
    ...opts
  }: Partial<QuestionId> & Inferred<unknown>): Promise<unknown> => {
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
          id === undefined
            ? `The wizard needs an answer, but its input ended. Run ${sentry`wizard`} in an interactive terminal.`
            : `The wizard needs an answer to this question (${JSON.stringify(id)}), but its input ended. Run ${sentry`wizard`} in an interactive terminal, or ${howToAnswer(id)}.`,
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
export const terminal: QuestionPrompts & {
  /** Whether a person can answer at a terminal: stdin is one */
  attached: () => boolean;
} = {
  attached: () => isatty(0),
  confirm: withRequiredInput("confirm"),
  multiselect: withRequiredInput("multiselect"),
  select: withRequiredInput("select"),
  text: withRequiredInput("text"),
};

/** How the log line of an inferred answer shows `value`. */
function shownInferred(
  value: unknown,
  options: readonly { value: unknown; label?: string }[] | undefined,
): string {
  if (typeof value === "boolean") {
    return value ? "yes" : "no";
  }
  return (
    options?.find((option) => option.value === value)?.label ?? String(value)
  );
}

/**
 * Clack's `name` prompt that returns the given answer to its question, or
 * else the inferred one, logged so the run's output still shows it, instead
 * of asking.
 */
function answeredOrAsked<K extends QuestionPrompt>(
  name: K,
): QuestionPrompts[K] {
  const ask = async (
    opts: Parameters<QuestionPrompts[K]>[0],
  ): Promise<unknown> => {
    const given = givenAnswer(name, opts);
    const { inferred } = opts as Inferred<unknown>;
    if (!given && inferred) {
      const options = (
        opts as { options?: { value: unknown; label?: string }[] }
      ).options;
      log().info(
        `${opts.message} ${shownInferred(inferred.value, options)} (${inferred.because})`,
      );
      return inferred.value;
    }
    if (!given && wizardRecordSink()) {
      Sentry.setTag("wizard.outcome", "needs-answer");
      stopAtQuestion({ type: "question", ...describeQuestion(name, opts) });
    }
    if (!given) {
      return await (terminal[name] as (o: typeof opts) => Promise<unknown>)(
        opts,
      );
    }
    log().info(given.line);
    return given.value;
  };
  return ask as QuestionPrompts[K];
}

/**
 * Ask a step only a person at a terminal can do with clack's `confirm` or
 * `select`, or resolve to `undefined` without asking, after logging its
 * follow-up, when nobody is at a terminal or `--json` is on.
 */
async function askAtTerminal<Options extends AtTerminal, Answer>(
  opts: Options,
  ask: (promptOpts: Omit<Options, "followUp">) => Promise<Answer>,
): Promise<Answer | undefined> {
  const { followUp, ...promptOpts } = opts;
  if (wizardRecordSink() || !terminal.attached()) {
    if (followUp) {
      log().warn(`Follow-up: ${followUp}`);
    }
    return;
  }
  return await ask(promptOpts);
}

/** Clack's prompts that would ask a question without an id. */
type PromptsWithoutId = "group" | "groupMultiselect" | "password" | "selectKey";

/**
 * The clack prompts and log helpers the wizards call. The output helpers
 * look up clack's function when called, like the question prompts, and
 * `log` is a getter, so a test's mock of `@clack/prompts` is what a person
 * sees.
 */
export const clack = {
  ...(clackPrompts as Omit<typeof clackPrompts, PromptsWithoutId>),
  get log() {
    return log();
  },
  intro: recordedOr("intro", (title) => ({
    type: "step",
    message: plain(title).trim(),
  })),
  outro: recordedOr("outro", (message) => ({
    type: "log",
    level: "info",
    message: plain(message),
  })),
  note: recordedOr("note", (message, title) => ({
    type: "log",
    level: "info",
    message: plain(message),
    ...(title && { title: plain(title) }),
  })),
  cancel: recordedOr("cancel", (message) => ({
    type: "log",
    level: "warn",
    message: plain(message),
  })),
  spinner,
  confirm: answeredOrAsked("confirm"),
  multiselect: answeredOrAsked("multiselect"),
  select: answeredOrAsked("select"),
  text: answeredOrAsked("text"),
  /** Steps only a person at a terminal can do; see the module comment */
  atTerminal: {
    confirm: (opts: ConfirmOptions & AtTerminal) =>
      askAtTerminal(opts, (promptOpts) =>
        // Asked without an id, which only the input-ended message reads.
        terminal.confirm(promptOpts as ConfirmOptions & QuestionId),
      ),
    select: <Value>(opts: SelectOptions<Value> & AtTerminal) =>
      askAtTerminal(opts, (promptOpts) =>
        terminal.select<Value>(promptOpts as SelectOptions<Value> & QuestionId),
      ),
  },
  rawOutput,
};
