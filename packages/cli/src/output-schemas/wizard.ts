/**
 * Output schema of `sentry wizard --json`: one object, written when the run
 * ends, however it ends.
 *
 * `question` names the question the run stopped at by the same `id` that
 * flags and `--answers` use, so a caller answers it with them and runs the
 * wizard again.
 */

import {
  array,
  boolean,
  description,
  type InferOutput,
  literal,
  nullable,
  number,
  object,
  optional,
  picklist,
  pipe,
  record,
  string,
  union,
  unknown,
  variant,
} from "valibot";

/** The `type` of each message, described once for the field table. */
const messageType = <T extends string>(type: T) =>
  pipe(literal(type), description("Message type: log, step or snippet"));

/** What a question's answer is, in the words of the `--answers` file. */
const ANSWER_KINDS = ["boolean", "choice", "choices", "text"] as const;

/** An option's value, as an `--answers` file or a flag gives it. */
const AnswerValueSchema = union([string(), number(), boolean()]);

/** A line the wizard logged, a note it showed, or a spinner's end. */
const WizardLogMessageSchema = object({
  type: messageType("log"),
  level: pipe(
    picklist(["info", "success", "warn", "error", "message"]),
    description(
      "Log level of a log message: info, success, warn, error or message",
    ),
  ),
  message: pipe(
    string(),
    description("Text of a log or step message, without colors"),
  ),
  title: pipe(optional(string()), description("Title of a note")),
});

/** A step the wizard started, such as installing a package. */
const WizardStepMessageSchema = object({
  type: messageType("step"),
  message: string(),
});

/** Text to copy as it is, such as a code snippet to paste. */
const WizardSnippetMessageSchema = object({
  type: messageType("snippet"),
  text: pipe(
    string(),
    description("A snippet message's text, to copy as it is"),
  ),
});

/** What the wizard wrote while it ran, in order. */
const WizardMessageSchema = variant("type", [
  WizardLogMessageSchema,
  WizardStepMessageSchema,
  WizardSnippetMessageSchema,
]);

/** A question nothing answered, which stopped the run with exit code 1. */
const WizardQuestionSchema = object({
  id: pipe(
    string(),
    description(
      "Question ID: its --answers key, and for a yes/no question its flag",
    ),
  ),
  answer: pipe(
    picklist(ANSWER_KINDS),
    description(
      "Answer the question takes: boolean, choice, choices (a list) or text",
    ),
  ),
  message: pipe(string(), description("The question, without colors")),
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

/** What `sentry wizard --json` writes when the run ends. */
export const WizardOutputSchema = object({
  outcome: pipe(
    picklist(["success", "cancelled", "aborted", "needs-answer", "error"]),
    description(
      "How the run ended: success, cancelled, aborted, needs-answer (see question) or error",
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
    nullable(array(string())),
    description(
      "Files the run changed, from git status before and after, relative to the repository root; null outside a git repository",
    ),
  ),
  question: pipe(
    optional(WizardQuestionSchema),
    description(
      "The question the run stopped at, when outcome is needs-answer",
    ),
  ),
  rerun: pipe(
    optional(
      object({
        target: optional(string()),
        answers: record(string(), unknown()),
      }),
    ),
    description(
      "When outcome is needs-answer, how to run again: target, the <org>/<project> to pass so a project the run created isn't created again, and answers for --answers: the answers this run was given, plus force, update-packages and modify-config set to keep what it already did. Add the question's answer to them",
    ),
  ),
  messages: pipe(
    array(WizardMessageSchema),
    description("What the wizard wrote while it ran, in order"),
  ),
});

export type WizardOutput = InferOutput<typeof WizardOutputSchema>;
export type WizardMessage = InferOutput<typeof WizardMessageSchema>;
export type WizardQuestion = InferOutput<typeof WizardQuestionSchema>;
