/**
 * Answers to wizard questions given as `sentry wizard` flags or in its
 * `--answers` file.
 *
 * Every wizard prompt names its question with an `id` (`clack/prompts.ts`),
 * and `script/generate.ts wizard-questions` lists every question from those
 * ids in `src/generated/wizard-questions.ts`. From that list:
 *
 * - Each yes/no question gets a flag named after its id: `--replay` answers
 *   yes and `--no-replay` answers no, in every wizard that asks it.
 * - `--answers <file>` (`-` reads stdin) answers any question: a JSON object
 *   keyed by question id, whose values are `true`/`false`, one option's
 *   value, a list of them, or text, depending on the question.
 *
 * A flag wins over the file. A question nothing answered is asked as
 * before, so a run that answers some questions still prompts for the rest.
 * `sentry wizard` stores the answers with {@link setWizardAnswers} before a
 * flow starts, so a flow that hands over to another wizard, such as
 * sourcemaps redirecting to SvelteKit, keeps them, and the prompts read them
 * through {@link givenAnswer}, so a flow doesn't pass them along.
 */

import { stripVTControlCharacters } from "node:util";
import chalk from "chalk";
import { sentry } from "../../app-identity.js";
import { ValidationError } from "../../errors.js";
import { WIZARD_QUESTIONS } from "../../../generated/wizard-questions.js";

/** The clack prompts that ask a question. */
export type QuestionPrompt = "confirm" | "multiselect" | "select" | "text";

/** A yes/no question several prompts ask, worded once. */
type WizardAnswerFlagSpec = {
  /** What the question turns on; the prompt shows it in bold */
  readonly label: string;
  /** The question, which contains {@link label} */
  readonly question: string;
  /** The integrations that ask it, when not most of them */
  readonly only?: string;
};

/**
 * The yes/no questions that several prompts or wizards ask, in the order
 * `--help` lists them, before every other question's flag. Each one's
 * wording lives only here: `askFlagQuestion` asks it in these words, and
 * its flag's help text and the log line of an answer are built from it.
 * A prompt that asks one in its own words, such as the update question that
 * names the package, still answers to its id.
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
  example: {
    label: "example page or component",
    question:
      "Do you want to create an example page or component to test your Sentry setup?",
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
  "continue-unsupported": {
    label: "continue anyway",
    question:
      "Do you want to continue anyway when the setup isn't supported, such as an unsupported framework version or a missing package?",
  },
  "modify-config": {
    label: "change existing Sentry configuration",
    question:
      "Should the wizard change existing Sentry configuration in your project files?",
  },
  "install-package": {
    label: "install",
    question:
      "Do you want to install the packages the setup needs, such as the Sentry CLI?",
  },
  "build-command-confirmed": {
    label: "build command",
    question:
      "Is the package.json script the wizard found your production build command (your build and deploy command, for Wrangler)?",
  },
  force: {
    label: "continue",
    question:
      "Do you want to continue when the project isn't in a git repository or has uncommitted changes?",
  },
} as const satisfies Record<string, WizardAnswerFlagSpec>;

/** The id of a question `WIZARD_ANSWER_FLAGS` words. */
export type WizardAnswerFlag = keyof typeof WIZARD_ANSWER_FLAGS;

/** The id of a question a wizard asks: its flag and `--answers` key. */
export type WizardQuestionId = keyof typeof WIZARD_QUESTIONS;

/** One question, as the generated list describes it. */
type WizardQuestion = {
  readonly answer: "boolean" | "choice" | "choices" | "text";
  readonly question: string;
  readonly values?: readonly (string | number | boolean)[];
  readonly only?: string;
};

/** The id of a yes/no question, which has a `--<id>`/`--no-<id>` flag. */
export type WizardYesNoId = {
  [
    K in WizardQuestionId
  ]: (typeof WIZARD_QUESTIONS)[K]["answer"] extends "boolean" ? K : never;
}[WizardQuestionId];

/**
 * The yes/no question `sentry wizard --force` answers: whether to continue
 * in a project that isn't a git repository or has uncommitted changes. That
 * flag also skips the package manager's checks, so it isn't generated.
 */
const FORCE_QUESTION = "force";

/** The id of a yes/no question with a generated flag. */
export type WizardFlagId = Exclude<WizardYesNoId, typeof FORCE_QUESTION>;

/** Every generated flag's question, in the order `--help` lists them. */
export const WIZARD_YES_NO_IDS = Object.entries(WIZARD_QUESTIONS).flatMap(
  ([id, { answer }]) =>
    answer === "boolean" && id !== FORCE_QUESTION ? [id as WizardFlagId] : [],
);

/** The answers given for this run, by question id; unset means ask. */
export type WizardAnswers = Partial<Record<WizardQuestionId, unknown>>;

/** A given answer and where it came from, for the log line. */
type GivenAnswer = { value: unknown; source: "flag" | "file" };

let answers = new Map<string, GivenAnswer>();

function questionOf(id: string): WizardQuestion | undefined {
  return Object.hasOwn(WIZARD_QUESTIONS, id)
    ? (WIZARD_QUESTIONS as Record<string, WizardQuestion>)[id]
    : undefined;
}

function sharedSpec(id: string): WizardAnswerFlagSpec | undefined {
  return Object.hasOwn(WIZARD_ANSWER_FLAGS, id)
    ? (WIZARD_ANSWER_FLAGS as Record<string, WizardAnswerFlagSpec>)[id]
    : undefined;
}

/**
 * The questions a given answer other than yes or no has answered in this
 * run, by id and wording. A flow asks such a question again only when it
 * rejected the answer, such as a build artifacts path that doesn't exist,
 * and the same answer would be rejected forever.
 */
const answeredOnce = new Set<string>();

/**
 * Store the answers of this run, replacing those of an earlier one. Called
 * once by `sentry wizard` before the flow starts.
 *
 * @param fromFlags - Answers the `--<id>` flags gave, which win
 * @param fromFile - Answers the `--answers` file gave
 */
export function setWizardAnswers(
  fromFlags: WizardAnswers,
  fromFile: WizardAnswers = {},
): void {
  const given = (value: WizardAnswers, source: GivenAnswer["source"]) =>
    Object.entries(value).flatMap(([id, answer]) =>
      answer === undefined ? [] : [[id, { value: answer, source }] as const],
    );
  answers = new Map([...given(fromFile, "file"), ...given(fromFlags, "flag")]);
  answeredOnce.clear();
}

/**
 * The answers given for this run, from flags and the `--answers` file, as
 * an `--answers` file would give them.
 */
export function givenAnswers(): Record<string, unknown> {
  return Object.fromEntries(
    [...answers].map(([id, { value }]) => [id, value] as const),
  );
}

/** The question `flag` answers, as the prompt shows it. */
export function answerFlagQuestion(flag: WizardAnswerFlag): string {
  const { label, question } = WIZARD_ANSWER_FLAGS[flag];
  return question.replace(label, chalk.bold(label));
}

/** The help text of the flag of yes/no question `id`. */
export function answerFlagBrief(id: WizardYesNoId): string {
  const { question, only } = questionOf(id) as WizardQuestion;
  const integrations = only ? ` (${only} only)` : "";
  return `Answer yes to "${question}" instead of asking; --no-${id} answers no${integrations}`;
}

/** How a run without a terminal answers question `id`. */
export function howToAnswer(id: string): string {
  if (id === FORCE_QUESTION) {
    return "pass --force";
  }
  return questionOf(id)?.answer === "boolean"
    ? `pass --${id} or --no-${id}`
    : `answer "${id}" in an --answers file`;
}

/** Whether `value` can be written in JSON as it is: an option value or answer. */
function isPrimitive(value: unknown): value is string | number | boolean {
  return ["string", "number", "boolean"].includes(typeof value);
}

/** An option of a select or multiselect prompt. */
type PromptOption = { value: unknown; label?: string };

/** What `givenAnswer` and `describeQuestion` read of a prompt's options. */
type AskedQuestion = {
  id: string;
  message: string;
  /** A select's or multiselect's options */
  options?: readonly PromptOption[];
  /** A text prompt's check of a typed answer */
  validate?: (text: string) => string | Error | undefined;
  /** The answer a confirm, select or text prompt preselects */
  initialValue?: unknown;
  /** The answers a multiselect preselects */
  initialValues?: readonly unknown[];
  /** The answer of a text prompt left empty */
  defaultValue?: string;
};

/**
 * The option `answer` picks: the one whose value it is, or, for an option
 * whose value is not a string, number or boolean (such as a project or a
 * package manager), the one whose label it is, in any case.
 */
function pickOption(
  options: readonly PromptOption[],
  answer: unknown,
): PromptOption | undefined {
  return (
    options.find((option) => option.value === answer) ??
    options.find(
      (option) =>
        !isPrimitive(option.value) &&
        option.label !== undefined &&
        typeof answer === "string" &&
        stripVTControlCharacters(option.label).toLowerCase() ===
          answer.toLowerCase(),
    )
  );
}

/** How option `option` is shown in an answer's log line. */
function shownOption(option: PromptOption): string {
  return option.label ?? String(option.value);
}

/** The values a person can give for `options`, for an error message. */
function allowed(options: readonly PromptOption[]): string {
  return options
    .map((option) =>
      JSON.stringify(
        isPrimitive(option.value)
          ? option.value
          : stripVTControlCharacters(option.label ?? ""),
      ),
    )
    .join(", ");
}

/**
 * How an answer gives `option`: its value, or, for a value that is not a
 * string, number or boolean (such as a project), its label.
 */
function answerFor(option: PromptOption): string | number | boolean {
  return isPrimitive(option.value)
    ? option.value
    : stripVTControlCharacters(option.label ?? "");
}

/**
 * The question prompt `prompt` asks with `opts`, as `sentry wizard --json`
 * writes it for a caller to answer with a flag or `--answers`: each option
 * and the preselected answer as an answer would give them, without colors.
 */
export function describeQuestion(prompt: QuestionPrompt, opts: AskedQuestion) {
  const options = opts.options;
  const asAnswer = (value: unknown) => {
    const option = options?.find((candidate) => candidate.value === value);
    return option ? answerFor(option) : value;
  };
  const preselected =
    prompt === "multiselect"
      ? opts.initialValues?.map(asAnswer)
      : prompt === "text"
        ? (opts.defaultValue ?? opts.initialValue)
        : opts.initialValue === undefined
          ? undefined
          : asAnswer(opts.initialValue);
  return {
    id: opts.id,
    // Every prompt's id is in the generated list.
    answer: (questionOf(opts.id) as WizardQuestion).answer,
    message: stripVTControlCharacters(opts.message),
    ...(options && {
      options: options.map((option) => ({
        value: answerFor(option),
        label: stripVTControlCharacters(option.label ?? String(option.value)),
      })),
    }),
    ...(preselected !== undefined && { default: preselected }),
    hint: howToAnswer(opts.id),
  };
}

function badAnswer(id: string, problem: string): ValidationError {
  return new ValidationError(`The answer to "${id}" ${problem}.`, "answers");
}

/**
 * The given answer to the question prompt `prompt` asks with `opts`, as the
 * prompt returns it, and the line that logs it, or `undefined` when nothing
 * answered it.
 *
 * @throws {ValidationError} When the answer doesn't fit the question, such
 *   as a value none of the options has, or text `validate` rejects, or when
 *   the flow asks again a question it already answered with something other
 *   than yes or no, because it didn't accept that answer
 */
export function givenAnswer(
  prompt: QuestionPrompt,
  opts: AskedQuestion,
): { value: unknown; line: string } | undefined {
  const given = answers.get(opts.id);
  if (!given) {
    return;
  }
  const { value } = given;
  let shown: string;
  let returned: unknown = value;
  if (prompt === "confirm") {
    if (typeof value !== "boolean") {
      throw badAnswer(opts.id, "must be true or false");
    }
    shown = value ? "yes" : "no";
  } else if (prompt === "text") {
    if (typeof value !== "string") {
      throw badAnswer(opts.id, "must be text");
    }
    const invalid = opts.validate?.(value);
    if (invalid) {
      throw badAnswer(
        opts.id,
        `was not accepted: ${invalid instanceof Error ? invalid.message : invalid}`,
      );
    }
    shown = value;
  } else {
    const options = opts.options ?? [];
    const picks = prompt === "multiselect" ? value : [value];
    if (!Array.isArray(picks)) {
      throw badAnswer(opts.id, "must be a list of options");
    }
    const picked = picks.map((pick: unknown) => {
      const option = pickOption(options, pick);
      if (!option) {
        throw badAnswer(
          opts.id,
          `must be ${prompt === "multiselect" ? "a list of" : "one of"}: ${allowed(options)}`,
        );
      }
      return option;
    });
    returned =
      prompt === "multiselect"
        ? picked.map((option) => option.value)
        : picked[0]?.value;
    shown =
      typeof returned === "boolean"
        ? returned
          ? "yes"
          : "no"
        : picked.map(shownOption).join(", ") || "none";
  }
  const source =
    given.source === "file"
      ? "--answers"
      : `--${value === false ? "no-" : ""}${opts.id}`;
  const label = sharedSpec(opts.id)?.label;
  if (typeof returned !== "boolean") {
    const asked = `${opts.id}\0${opts.message}`;
    if (answeredOnce.has(asked)) {
      throw badAnswer(
        opts.id,
        `(${shown}) didn't work, and the wizard asked again. Change the answer, or leave it out and answer in an interactive terminal`,
      );
    }
    answeredOnce.add(asked);
  }
  const line = label
    ? `${label}: ${shown} (${source})`
    : `${opts.message} ${chalk.cyan(shown)} (${source})`;
  return { value: returned, line };
}

/**
 * Check the answers of an `--answers` file against the questions the
 * wizards ask, before a flow starts and changes anything. An option's value
 * is checked here when the prompt's options are literals; the prompt checks
 * the rest when it is asked.
 *
 * @param text - The file's content: a JSON object keyed by question id
 * @throws {ValidationError} For text that isn't a JSON object, an id no
 *   wizard asks, or an answer of the wrong type for its question
 */
export function parseWizardAnswers(text: string): WizardAnswers {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new ValidationError(
      `The --answers file is not valid JSON: ${(error as Error).message}`,
      "answers",
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ValidationError(
      "The --answers file must hold a JSON object keyed by question id.",
      "answers",
    );
  }
  for (const [id, value] of Object.entries(parsed)) {
    // Names the file's JSON Schema, for editors.
    if (id === "$schema") {
      continue;
    }
    const question = questionOf(id);
    if (!question) {
      throw new ValidationError(
        `The --answers file answers "${id}", which no wizard asks. The wizard docs list the question ids, and ${sentry`wizard --help`} the yes/no ones.`,
        "answers",
      );
    }
    const { answer, values } = question;
    const fits = (pick: unknown) =>
      values === undefined
        ? isPrimitive(pick)
        : isPrimitive(pick) && values.includes(pick);
    const ok =
      answer === "boolean"
        ? typeof value === "boolean"
        : answer === "text"
          ? typeof value === "string"
          : answer === "choices"
            ? Array.isArray(value) && value.every(fits)
            : fits(value);
    if (!ok) {
      const expected =
        answer === "boolean"
          ? "true or false"
          : answer === "text"
            ? "text"
            : values
              ? `${answer === "choices" ? "a list of" : "one of"}: ${values.map((v) => JSON.stringify(v)).join(", ")}`
              : answer === "choices"
                ? "a list of options"
                : "an option";
      throw badAnswer(id, `must be ${expected}`);
    }
  }
  const { $schema: _schema, ...answered } = parsed as Record<string, unknown>;
  return answered;
}
