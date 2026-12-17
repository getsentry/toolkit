/**
 * Output schema of `sentry wizard --json`: a stream of records, one per
 * line when piped, told apart by `type`.
 *
 * A `question` record names its question by the same `id` that flags and
 * `--answers` use, so a caller answers it with them and runs the wizard
 * again. A reader that answers questions live on stdin would take the same
 * ids, so these records need no change for it.
 */

import {
  array,
  boolean,
  description,
  type InferOutput,
  literal,
  number,
  object,
  optional,
  picklist,
  pipe,
  string,
  union,
  unknown,
  variant,
} from "valibot";

/** The `type` of each record, described once for the field table. */
const recordType = <T extends string>(type: T) =>
  pipe(
    literal(type),
    description("Record type: log, step, snippet, question or result"),
  );

/** What a question's answer is, in the words of the `--answers` file. */
const ANSWER_KINDS = ["boolean", "choice", "choices", "text"] as const;

/** An option's value, as an `--answers` file or a flag gives it. */
const AnswerValueSchema = union([string(), number(), boolean()]);

/** A line the wizard logged, a note it showed, or a spinner's end. */
export const WizardLogRecordSchema = object({
  type: recordType("log"),
  level: pipe(
    picklist(["info", "success", "warn", "error", "message"]),
    description(
      "Log level of a log record: info, success, warn, error or message",
    ),
  ),
  message: pipe(
    string(),
    description("Text of a log, step or question record, without colors"),
  ),
  title: pipe(optional(string()), description("Title of a note")),
});

/** A step the wizard started, such as installing a package. */
export const WizardStepRecordSchema = object({
  type: recordType("step"),
  message: string(),
});

/** Text to copy as it is, such as a code snippet to paste. */
export const WizardSnippetRecordSchema = object({
  type: recordType("snippet"),
  text: pipe(
    string(),
    description("A snippet record's text, to copy as it is"),
  ),
});

/**
 * A question nothing answered. The wizard writes it, then its result, and
 * stops with exit code 1 instead of asking.
 */
export const WizardQuestionRecordSchema = object({
  type: recordType("question"),
  id: pipe(
    string(),
    description(
      "Question ID: its --answers key, and for a yes/no question its flag",
    ),
  ),
  answer: pipe(
    picklist(ANSWER_KINDS),
    description(
      "Answer a question takes: boolean, choice, choices (a list) or text",
    ),
  ),
  message: string(),
  options: pipe(
    optional(
      array(
        object({
          value: AnswerValueSchema,
          label: string(),
        }),
      ),
    ),
    description("A choice question's options; answer with an option's value"),
  ),
  default: pipe(
    optional(unknown()),
    description("The answer the prompt would preselect, when it has one"),
  ),
  hint: pipe(
    string(),
    description("How to answer the question, such as the flag to pass"),
  ),
});

/** The last record of every run. */
export const WizardResultRecordSchema = object({
  type: recordType("result"),
  outcome: pipe(
    picklist(["success", "cancelled", "aborted", "needs-answer", "error"]),
    description(
      "How the run ended: success, cancelled, aborted, needs-answer (a question record came before) or error",
    ),
  ),
  exitCode: pipe(number(), description("Exit code of the run")),
  integration: pipe(
    optional(string()),
    description("Integration set up, once known"),
  ),
  org: pipe(optional(string()), description("Organization slug, once known")),
  project: pipe(optional(string()), description("Project slug, once known")),
  packages: pipe(
    array(
      object({
        name: string(),
        packageManager: string(),
      }),
    ),
    description("Packages installed or updated, with the package manager"),
  ),
  files: pipe(
    union([array(string()), literal("unknown")]),
    description(
      "Files the run changed, from git status before and after, relative to the repository root; unknown outside a git repository",
    ),
  ),
});

/** One record of `sentry wizard --json`. */
export const WizardRecordSchema = variant("type", [
  WizardLogRecordSchema,
  WizardStepRecordSchema,
  WizardSnippetRecordSchema,
  WizardQuestionRecordSchema,
  WizardResultRecordSchema,
]);

export type WizardRecord = InferOutput<typeof WizardRecordSchema>;
export type WizardQuestionRecord = InferOutput<
  typeof WizardQuestionRecordSchema
>;
export type WizardResultRecord = InferOutput<typeof WizardResultRecordSchema>;
