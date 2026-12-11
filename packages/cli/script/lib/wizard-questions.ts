/**
 * Find Every Question the Setup Wizards Ask
 *
 * Every wizard prompt (`clack.confirm`, `clack.select`, `clack.multiselect`,
 * `clack.text`) takes an `id`, which the prompt's type requires. This module
 * parses the wizard sources with the TypeScript compiler and lists each
 * question once, by id, with the kind of answer it takes and its wording, so
 * `sentry wizard` can build its flags and its `--answers` checks from the
 * prompts themselves instead of a list kept by hand.
 *
 * An `id` is a string literal, with two exceptions:
 *
 * - A parameter typed `WizardAnswerFlag`: the prompt asks one of the
 *   questions `WIZARD_ANSWER_FLAGS` words (`askFlagQuestion`). Those
 *   questions come from that table instead.
 * - Another parameter of the function the prompt is in, such as
 *   `askForItemSelection(items, message, id)`. Each call of that function
 *   then passes the id as a string literal, and the question's wording, when
 *   it is a parameter too, from the same call.
 *
 * Anything else, a mismatched kind or wording for one id, or an id that
 * isn't kebab-case, is an error that names the file and line.
 */

import ts from "@typescript/typescript6";

/** The kind of answer a question takes in `--answers`. */
export type WizardAnswerKind = "boolean" | "choice" | "choices" | "text";

/** A literal value of a select option. */
export type WizardOptionValue = string | number | boolean;

/** One question, as `src/generated/wizard-questions.ts` lists it. */
export type WizardQuestion = {
  /** What the answer is: yes/no, one option, several options, or text */
  answer: WizardAnswerKind;
  /** The wording, with `…` for the parts filled in at runtime */
  question: string;
  /** The values a `choice` or `choices` answer can take, when they are literals */
  values?: readonly WizardOptionValue[];
  /** The integrations that ask it, when `WIZARD_ANSWER_FLAGS` says so */
  only?: string;
};

/** The table that words the questions several prompts share. */
const SHARED_TABLE = "WIZARD_ANSWER_FLAGS";
/** The type of a parameter that holds one of that table's ids. */
const SHARED_ID_TYPE = "WizardAnswerFlag";
/** The `clack` prompts that ask a question. */
const PROMPTS = new Set(["confirm", "select", "multiselect", "text"]);
const ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** One prompt call found in the sources, before ids are merged. */
type Asked = {
  id: string;
  answer: WizardAnswerKind;
  question: string;
  values?: readonly WizardOptionValue[];
  at: string;
};

/** A prompt whose id or wording is a parameter of `fn`, resolved at its calls. */
type Forwarded = {
  fn: string;
  idIndex: number;
  /** Index of the parameter holding the wording, if the wording is one */
  messageIndex?: number;
  answer: WizardAnswerKind;
  values?: readonly WizardOptionValue[];
  at: string;
};

/** A problem in the sources, with where it is. */
export class WizardQuestionError extends Error {
  constructor(at: string, message: string) {
    super(`${at}: ${message}`);
    this.name = "WizardQuestionError";
  }
}

function location(source: ts.SourceFile, node: ts.Node): string {
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return `${source.fileName}:${line + 1}`;
}

function propertyName(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteral(name)
    ? name.text
    : undefined;
}

/** The value of property `name` in `object`; a shorthand gives its identifier. */
function property(
  object: ts.ObjectLiteralExpression,
  name: string,
): ts.Expression | undefined {
  for (const prop of object.properties) {
    if (ts.isPropertyAssignment(prop) && propertyName(prop.name) === name) {
      return prop.initializer;
    }
    if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === name) {
      return prop.name;
    }
  }
  return;
}

function isStringLiteral(
  node: ts.Node,
): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

/**
 * The wording of a message expression: literal text as it is, and `…` for
 * a part filled in at runtime. `chalk` calls on literal text keep the text.
 */
export function messageText(node: ts.Expression): string {
  const render = (expr: ts.Expression): string => {
    if (isStringLiteral(expr)) {
      return expr.text;
    }
    if (ts.isParenthesizedExpression(expr)) {
      return render(expr.expression);
    }
    if (ts.isTemplateExpression(expr)) {
      return (
        expr.head.text +
        expr.templateSpans
          .map((span) => render(span.expression) + span.literal.text)
          .join("")
      );
    }
    if (
      ts.isBinaryExpression(expr) &&
      expr.operatorToken.kind === ts.SyntaxKind.PlusToken
    ) {
      return render(expr.left) + render(expr.right);
    }
    if (
      ts.isCallExpression(expr) &&
      expr.arguments.length === 1 &&
      expr.expression.getText().startsWith("chalk.")
    ) {
      const [arg] = expr.arguments;
      return arg ? render(arg) : "…";
    }
    return "…";
  };
  return render(node).replace(/\s+/g, " ").trim();
}

/** The literal option values of a select, or `undefined` when any is computed. */
function optionValues(
  options: ts.Expression | undefined,
): WizardOptionValue[] | undefined {
  if (!(options && ts.isArrayLiteralExpression(options))) {
    return;
  }
  const values: WizardOptionValue[] = [];
  for (const element of options.elements) {
    if (!ts.isObjectLiteralExpression(element)) {
      return;
    }
    const value = property(element, "value");
    if (!value) {
      return;
    }
    if (isStringLiteral(value)) {
      values.push(value.text);
    } else if (ts.isNumericLiteral(value)) {
      values.push(Number(value.text));
    } else if (value.kind === ts.SyntaxKind.TrueKeyword) {
      values.push(true);
    } else if (value.kind === ts.SyntaxKind.FalseKeyword) {
      values.push(false);
    } else {
      return;
    }
  }
  return values;
}

/**
 * The kind of answer a prompt takes. A select whose options include yes
 * and no is a yes/no question, which gets a flag.
 */
function answerKind(
  prompt: string,
  values: readonly WizardOptionValue[] | undefined,
): WizardAnswerKind {
  if (prompt === "confirm") {
    return "boolean";
  }
  if (prompt === "text") {
    return "text";
  }
  if (prompt === "multiselect") {
    return "choices";
  }
  return values?.includes(true) && values.includes(false)
    ? "boolean"
    : "choice";
}

/** The function `node` is in, with the name its callers use. */
function enclosingFunction(
  node: ts.Node,
): { name: string; params: ts.NodeArray<ts.ParameterDeclaration> } | undefined {
  // A source file's parent is undefined, whatever its type says.
  const parentOf = (child: ts.Node): ts.Node | undefined => child.parent;
  for (let current = parentOf(node); current; current = parentOf(current)) {
    if (ts.isFunctionDeclaration(current) && current.name) {
      return { name: current.name.text, params: current.parameters };
    }
    if (
      (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) &&
      ts.isVariableDeclaration(current.parent) &&
      ts.isIdentifier(current.parent.name)
    ) {
      return { name: current.parent.name.text, params: current.parameters };
    }
    if (ts.isFunctionLike(current)) {
      return;
    }
  }
  return;
}

function parameterIndex(
  params: ts.NodeArray<ts.ParameterDeclaration>,
  name: string,
): number {
  return params.findIndex(
    (param) => ts.isIdentifier(param.name) && param.name.text === name,
  );
}

/** Read the shared questions from the `WIZARD_ANSWER_FLAGS` object literal. */
function readSharedTable(
  source: ts.SourceFile,
): Map<string, WizardQuestion> | undefined {
  let table: ts.ObjectLiteralExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === SHARED_TABLE &&
      node.initializer
    ) {
      let init: ts.Expression = node.initializer;
      while (ts.isSatisfiesExpression(init) || ts.isAsExpression(init)) {
        init = init.expression;
      }
      if (ts.isObjectLiteralExpression(init)) {
        table = init;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!table) {
    return;
  }
  const questions = new Map<string, WizardQuestion>();
  for (const prop of table.properties) {
    const id = ts.isPropertyAssignment(prop) && propertyName(prop.name);
    if (!(id && ts.isObjectLiteralExpression(prop.initializer))) {
      throw new WizardQuestionError(
        location(source, prop),
        `every ${SHARED_TABLE} entry is \`id: { … }\``,
      );
    }
    const question = property(prop.initializer, "question");
    const only = property(prop.initializer, "only");
    if (!(question && isStringLiteral(question))) {
      throw new WizardQuestionError(
        location(source, prop),
        `${SHARED_TABLE}.${id}.question must be a string literal`,
      );
    }
    questions.set(id, {
      answer: "boolean",
      question: question.text,
      ...(only && isStringLiteral(only) ? { only: only.text } : {}),
    });
  }
  return questions;
}

/**
 * List every question the wizard sources ask, by id: the shared questions
 * first, in their table's order, then the rest by id.
 *
 * @param sources - The wizard sources, by path
 * @throws {WizardQuestionError} For a prompt whose id can't be found, or two
 *   prompts that share an id but not its kind, values or wording
 */
export function collectWizardQuestions(
  sources: ReadonlyMap<string, string>,
): Map<string, WizardQuestion> {
  const files = [...sources].map(([path, text]) =>
    ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true),
  );
  let shared: Map<string, WizardQuestion> | undefined;
  const asked: Asked[] = [];
  const forwarded: Forwarded[] = [];
  const calls = new Map<string, { call: ts.CallExpression; at: string }[]>();

  for (const source of files) {
    shared ??= readSharedTable(source);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        if (ts.isIdentifier(node.expression)) {
          const list = calls.get(node.expression.text) ?? [];
          list.push({ call: node, at: location(source, node) });
          calls.set(node.expression.text, list);
        }
        if (
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.expression.getText(source) === "clack" &&
          PROMPTS.has(node.expression.name.text)
        ) {
          collectPrompt(source, node, node.expression.name.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  function collectPrompt(
    source: ts.SourceFile,
    call: ts.CallExpression,
    prompt: string,
  ): void {
    const at = location(source, call);
    const [options] = call.arguments;
    if (!(options && ts.isObjectLiteralExpression(options))) {
      throw new WizardQuestionError(
        at,
        `pass clack.${prompt} an object literal with an \`id\``,
      );
    }
    const id = property(options, "id");
    const message = property(options, "message");
    if (!(id && message)) {
      throw new WizardQuestionError(
        at,
        `clack.${prompt} needs an \`id\` and a \`message\``,
      );
    }
    const values =
      prompt === "select" || prompt === "multiselect"
        ? optionValues(property(options, "options"))
        : undefined;
    const answer = answerKind(prompt, values);
    // Yes and no are all a yes/no question's answers need to say.
    const listed = answer === "boolean" ? undefined : values;
    if (isStringLiteral(id)) {
      asked.push({
        id: id.text,
        answer,
        question: messageText(message),
        ...(listed ? { values: listed } : {}),
        at,
      });
      return;
    }
    const fn = ts.isIdentifier(id) ? enclosingFunction(call) : undefined;
    const idIndex =
      fn && ts.isIdentifier(id) ? parameterIndex(fn.params, id.text) : -1;
    const param = fn?.params[idIndex];
    if (!(fn && param)) {
      throw new WizardQuestionError(
        at,
        "the `id` must be a string literal or a parameter of the function the prompt is in",
      );
    }
    if (param.type?.getText(source) === SHARED_ID_TYPE) {
      return;
    }
    const messageIndex = ts.isIdentifier(message)
      ? parameterIndex(fn.params, message.text)
      : -1;
    forwarded.push({
      fn: fn.name,
      idIndex,
      ...(messageIndex >= 0 ? { messageIndex } : {}),
      answer,
      ...(listed ? { values: listed } : {}),
      at,
    });
  }

  for (const prompt of forwarded) {
    const callers = calls.get(prompt.fn) ?? [];
    if (callers.length === 0) {
      throw new WizardQuestionError(
        prompt.at,
        `the \`id\` is a parameter of ${prompt.fn}, which nothing calls`,
      );
    }
    for (const { call, at } of callers) {
      const id = call.arguments[prompt.idIndex];
      if (!(id && isStringLiteral(id))) {
        throw new WizardQuestionError(
          at,
          `pass ${prompt.fn} its question id as a string literal`,
        );
      }
      const message =
        prompt.messageIndex === undefined
          ? undefined
          : call.arguments[prompt.messageIndex];
      asked.push({
        id: id.text,
        answer: prompt.answer,
        question: message ? messageText(message) : "…",
        ...(prompt.values ? { values: prompt.values } : {}),
        at,
      });
    }
  }

  const questions = new Map<string, WizardQuestion>(shared ?? []);
  const firstAt = new Map<string, string>();
  for (const entry of asked.sort((a, b) => a.at.localeCompare(b.at))) {
    if (!ID_PATTERN.test(entry.id)) {
      throw new WizardQuestionError(
        entry.at,
        `question id "${entry.id}" must be kebab-case`,
      );
    }
    const known = questions.get(entry.id);
    if (shared?.has(entry.id)) {
      if (entry.answer !== "boolean") {
        throw new WizardQuestionError(
          entry.at,
          `"${entry.id}" is a yes/no question in ${SHARED_TABLE}, but this prompt doesn't take yes or no`,
        );
      }
      continue;
    }
    const { at, id, ...question } = entry;
    if (!known) {
      questions.set(id, question);
      firstAt.set(id, at);
      continue;
    }
    const differs =
      known.answer !== question.answer
        ? "kind of answer"
        : JSON.stringify(known.values) !== JSON.stringify(question.values)
          ? "options"
          : known.question !== question.question
            ? "wording"
            : undefined;
    if (differs) {
      throw new WizardQuestionError(
        at,
        `"${id}" is also asked at ${firstAt.get(id)} with other ${differs}. Give each prompt its own id, or, for one yes/no question asked in several ways, word it once in ${SHARED_TABLE}`,
      );
    }
  }

  const sharedIds = [...(shared?.keys() ?? [])];
  const rest = [...questions.keys()].filter((id) => !shared?.has(id)).sort();
  return new Map(
    [...sharedIds, ...rest].map((id) => [
      id,
      questions.get(id) as WizardQuestion,
    ]),
  );
}
