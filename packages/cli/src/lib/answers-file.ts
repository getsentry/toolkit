/**
 * Answers given as flags or in a JSON file, for commands that take many
 * named values: `sentry wizard` (its questions, with `--answers`) and
 * `sentry dsn edit` (a key's settings, with `--settings`).
 *
 * A command lists what it takes once, by id, as {@link AnswerSpec}s. From
 * that list:
 *
 * - each yes/no id gets a boolean flag ({@link yesNoFlags}): `--<id>`
 *   answers yes and `--no-<id>` answers no;
 * - the file is a JSON object keyed by id ({@link readAnswersFile}), whose
 *   values are `true`/`false`, one of the listed values, a list of them, or
 *   text, depending on the id. `-` reads it from stdin.
 *
 * A flag wins over the file: the command merges {@link answersFromFlags}
 * over the file's answers.
 */

import { readFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import { ValidationError } from "./errors.js";

/** What the answer to one id must be. */
export type AnswerSpec = {
  readonly answer: "boolean" | "choice" | "choices" | "text";
  /** The values a choice may take; any string, number or boolean if unset */
  readonly values?: readonly (string | number | boolean)[];
};

/** How a command names its answers file and its ids in errors. */
export type AnswersFileOptions = {
  /** The flag that names the file, without dashes, such as `answers` */
  readonly flag: string;
  /** What the file's keys are, such as `question id` */
  readonly keyNoun: string;
  /** The error message for a key no spec has */
  readonly unknownKey: (id: string) => string;
  /** How an error names the answer to `id`, such as `The answer to "id"` */
  readonly answerTo: (id: string) => string;
};

/** Whether `value` can be written in JSON as it is: an option value or answer. */
export function isPrimitive(
  value: unknown,
): value is string | number | boolean {
  return ["string", "number", "boolean"].includes(typeof value);
}

/** What the answer to a spec must be, for an error message. */
function expected({ answer, values }: AnswerSpec): string {
  if (answer === "boolean") {
    return "true or false";
  }
  if (answer === "text") {
    return "text";
  }
  if (values) {
    return `${answer === "choices" ? "a list of" : "one of"}: ${values.map((v) => JSON.stringify(v)).join(", ")}`;
  }
  return answer === "choices" ? "a list of options" : "an option";
}

/** Whether `value` is an answer `spec` takes. */
function fits({ answer, values }: AnswerSpec, value: unknown): boolean {
  const fitsOne = (pick: unknown) =>
    isPrimitive(pick) && (values === undefined || values.includes(pick));
  switch (answer) {
    case "boolean":
      return typeof value === "boolean";
    case "text":
      return typeof value === "string";
    case "choices":
      return Array.isArray(value) && value.every(fitsOne);
    default:
      return fitsOne(value);
  }
}

/**
 * Check an answers file against `specs`, before the command changes
 * anything.
 *
 * @param content - The file's content: a JSON object keyed by id. A
 *   `$schema` key, which names the file's JSON Schema for editors, is
 *   left out.
 * @throws {ValidationError} For text that isn't a JSON object, an id no
 *   spec has, or an answer of the wrong type for its id
 */
export function parseAnswers(
  content: string,
  specs: Readonly<Record<string, AnswerSpec>>,
  options: AnswersFileOptions,
): Record<string, unknown> {
  const { flag } = options;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new ValidationError(
      `The --${flag} file is not valid JSON: ${(error as Error).message}`,
      flag,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ValidationError(
      `The --${flag} file must hold a JSON object keyed by ${options.keyNoun}.`,
      flag,
    );
  }
  const { $schema: _schema, ...answers } = parsed as Record<string, unknown>;
  for (const [id, value] of Object.entries(answers)) {
    const spec = Object.hasOwn(specs, id) ? specs[id] : undefined;
    if (!spec) {
      throw new ValidationError(options.unknownKey(id), flag);
    }
    if (!fits(spec, value)) {
      throw new ValidationError(
        `${options.answerTo(id)} must be ${expected(spec)}.`,
        flag,
      );
    }
  }
  return answers;
}

/**
 * The answers in the file at `path`, or on stdin for `-`, checked with
 * {@link parseAnswers}.
 *
 * @throws {ValidationError} When the file can't be read or its answers
 *   don't fit the specs
 */
export async function readAnswersFile(
  path: string,
  stdin: NodeJS.ReadStream,
  specs: Readonly<Record<string, AnswerSpec>>,
  options: AnswersFileOptions,
): Promise<Record<string, unknown>> {
  let content: string;
  try {
    content = path === "-" ? await text(stdin) : await readFile(path, "utf-8");
  } catch (error) {
    throw new ValidationError(
      `Could not read the --${options.flag} file ${path}: ${(error as Error).message}`,
      options.flag,
    );
  }
  return parseAnswers(content, specs, options);
}

/** An optional boolean flag: `--<id>` answers yes, `--no-<id>` no. */
type YesNoFlag = {
  readonly kind: "boolean";
  readonly brief: string;
  readonly optional: true;
};

/** One optional boolean flag per yes/no id. Unset leaves the answer open. */
export function yesNoFlags<Id extends string>(
  ids: readonly Id[],
  brief: (id: Id) => string,
): Record<Id, YesNoFlag> {
  return Object.fromEntries(
    ids.map((id) => [
      id,
      { kind: "boolean", brief: brief(id), optional: true },
    ]),
  ) as Record<Id, YesNoFlag>;
}

/** The answers among `flags` for `ids`, leaving out the flags that are unset. */
export function answersFromFlags<Id extends string>(
  ids: readonly Id[],
  flags: Readonly<Partial<Record<Id, unknown>>>,
): Partial<Record<Id, unknown>> {
  return Object.fromEntries(
    ids.flatMap((id) => (flags[id] === undefined ? [] : [[id, flags[id]]])),
  ) as Partial<Record<Id, unknown>>;
}
