/**
 * The JSON Schema of a `sentry wizard --answers` file, built from the list
 * of wizard questions. `sentry schema wizard answers --json` prints it, and the
 * docs site serves it at {@link WIZARD_ANSWERS_SCHEMA_URL}, so an answers
 * file can name it in `$schema` for editor completion and checks. The
 * wizard never fetches it: `parseWizardAnswers` checks a file against the
 * questions built into this version.
 */

/** Where the docs site serves the schema of the latest release. */
export const WIZARD_ANSWERS_SCHEMA_URL =
  "https://cli.sentry.dev/schemas/wizard-answers.json";

/** One question, as `src/generated/wizard-questions.ts` lists it. */
type Question = {
  readonly answer: "boolean" | "choice" | "choices" | "text";
  readonly question: string;
  readonly values?: readonly (string | number | boolean)[];
  readonly only?: string;
};

/** Any option value or label an answer can name. */
const ANY_OPTION = { type: ["string", "number", "boolean"] } as const;

/** The schema of the answer to `question`. */
function answerSchema({
  answer,
  question,
  values,
  only,
}: Question): Record<string, unknown> {
  const description = only ? `${question} (${only} only)` : question;
  const option = values ? { enum: values } : ANY_OPTION;
  switch (answer) {
    case "boolean":
      return { description, type: "boolean" };
    case "text":
      return { description, type: "string" };
    case "choices":
      return { description, type: "array", items: option };
    default:
      return { description, ...option };
  }
}

/**
 * The JSON Schema of an `--answers` file that answers `questions`, keyed by
 * question id.
 */
export function wizardAnswersSchema(
  questions: Readonly<Record<string, Question>>,
): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: WIZARD_ANSWERS_SCHEMA_URL,
    title: "Setup wizard answers",
    description:
      "Answers to the setup wizard's questions, keyed by question id, for its --answers flag. A question left out is asked.",
    type: "object",
    properties: {
      $schema: { type: "string" },
      ...Object.fromEntries(
        Object.entries(questions).map(([id, question]) => [
          id,
          answerSchema(question),
        ]),
      ),
    },
    additionalProperties: false,
  };
}
