/**
 * Tests for `script/lib/wizard-questions.ts`, which lists the wizard
 * questions from the `id` of each prompt, and for the list it builds from
 * the real wizard sources.
 */

import { describe, expect, test } from "vitest";
import {
  collectWizardQuestions,
  WizardQuestionError,
} from "../../script/lib/wizard-questions.js";
import { WIZARD_QUESTIONS } from "../../src/generated/wizard-questions.js";

const SHARED = `
export const WIZARD_ANSWER_FLAGS = {
  tracing: { label: "Tracing", question: "Do you want to enable Tracing?" },
  "pod-install": {
    label: "pod install",
    question: "Do you want to run pod install now?",
    only: "react-native",
  },
} as const satisfies Record<string, WizardAnswerFlagSpec>;
`;

/** The questions of `sources`, each a file's text, with the shared table. */
function collect(...sources: string[]) {
  return Object.fromEntries(
    collectWizardQuestions(
      new Map([
        ["answers.ts", SHARED],
        ...sources.map((text, index) => [`wizard-${index}.ts`, text] as const),
      ]),
    ),
  );
}

describe("collectWizardQuestions", () => {
  test("lists the shared questions first, then each prompt's question by id", () => {
    expect(
      collect(`
        await clack.text({ id: "project-name", message: "What should the project be called?" });
        await clack.confirm({ id: "continue-without-git", message: "Continue?" });
      `),
    ).toEqual({
      tracing: {
        answer: "boolean",
        question: "Do you want to enable Tracing?",
      },
      "pod-install": {
        answer: "boolean",
        question: "Do you want to run pod install now?",
        only: "react-native",
      },
      "continue-without-git": { answer: "boolean", question: "Continue?" },
      "project-name": {
        answer: "text",
        question: "What should the project be called?",
      },
    });
  });

  test("a select with yes and no is a yes/no question; other selects list their literal values", () => {
    const questions = collect(`
      clack.select({ id: "tunnel-route", message: "Route?", options: [
        { value: true, label: "Yes" }, { value: false, label: "No" },
      ] });
      clack.select({ id: "build-tool", message: "Which tool?", options: [
        { value: "vite", label: "Vite" }, { value: "tsc", label: "tsc" },
      ] });
      clack.select({ id: "package-manager", message: "Which one?", options: managers.map((m) => ({ value: m, label: m.label })) });
      clack.multiselect({ id: "mcp-editors", message: "Which editors?", options: [{ value: "cursor" }, { value: "vscode" }] });
    `);

    expect(questions["tunnel-route"]).toEqual({
      answer: "boolean",
      question: "Route?",
    });
    expect(questions["build-tool"]).toEqual({
      answer: "choice",
      question: "Which tool?",
      values: ["vite", "tsc"],
    });
    expect(questions["package-manager"]).toEqual({
      answer: "choice",
      question: "Which one?",
    });
    expect(questions["mcp-editors"]).toEqual({
      answer: "choices",
      question: "Which editors?",
      values: ["cursor", "vscode"],
    });
  });

  test("words a message's runtime parts as … and keeps chalk'd literal text", () => {
    const questions = collect(`
      clack.confirm({
        id: "install-package",
        message: \`Do you want to install \${chalk.cyan(pkgName)} in \${chalk.bold("package.json")}?\`,
      });
      clack.confirm({ id: "reduce-pii", message: "Reduce PII?\\n" + \`More: \${url}\` });
    `);

    expect(questions["install-package"]?.question).toBe(
      "Do you want to install … in package.json?",
    );
    expect(questions["reduce-pii"]?.question).toBe("Reduce PII? More: …");
  });

  test("takes a forwarded id and wording from each call of the function the prompt is in", () => {
    const questions = collect(
      `
      export async function askForItemSelection(items, message, id) {
        return await clack.select({ id, message, options: items.map((item) => ({ value: item, label: item })) });
      }
    `,
      `
      await askForItemSelection(lanes, "Select lane to add Sentry to:", "fastlane-lane");
      await askForItemSelection(targets, promptMessage, "xcode-target");
    `,
    );

    expect(questions["fastlane-lane"]).toEqual({
      answer: "choice",
      question: "Select lane to add Sentry to:",
    });
    expect(questions["xcode-target"]).toEqual({
      answer: "choice",
      question: "…",
    });
  });

  test("leaves a prompt whose id is a WizardAnswerFlag parameter to the shared table", () => {
    const questions = collect(`
      export async function askFlagQuestion(flag: WizardAnswerFlag) {
        return await clack.select({ id: flag, message: answerFlagQuestion(flag), options: [{ value: true }, { value: false }] });
      }
    `);

    expect(Object.keys(questions)).toEqual(["tracing", "pod-install"]);
  });

  test("one id may be asked twice in the same words", () => {
    const prompt = `clack.confirm({ id: "copy-mcp-config", message: "Copy configuration to clipboard?" });`;

    expect(collect(prompt, prompt)["copy-mcp-config"]).toEqual({
      answer: "boolean",
      question: "Copy configuration to clipboard?",
    });
  });

  test.each([
    [
      "a prompt without an id",
      `clack.confirm({ message: "Continue?" });`,
      "wizard-0.ts:1: clack.confirm needs an `id` and a `message`",
    ],
    [
      "an id that is neither a literal nor a parameter",
      `clack.confirm({ id: ids.continue, message: "Continue?" });`,
      "the `id` must be a string literal or a parameter",
    ],
    [
      "an id that isn't kebab-case",
      `clack.confirm({ id: "continueWithoutGit", message: "Continue?" });`,
      'question id "continueWithoutGit" must be kebab-case',
    ],
    [
      "a shared yes/no id on a prompt that doesn't take yes or no",
      `clack.text({ id: "tracing", message: "Tracing?" });`,
      '"tracing" is a yes/no question in WIZARD_ANSWER_FLAGS',
    ],
    [
      "one id asked in other words",
      `clack.confirm({ id: "continue", message: "Continue?" });
       clack.confirm({ id: "continue", message: "Go on?" });`,
      '"continue" is also asked at wizard-0.ts:1 with other wording',
    ],
    [
      "one id asked with another kind of answer",
      `clack.confirm({ id: "continue", message: "Continue?" });
       clack.text({ id: "continue", message: "Continue?" });`,
      "with other kind of answer",
    ],
    [
      "a forwarded id passed as a variable",
      `function ask(id) { return clack.confirm({ id, message: "Continue?" }); }
       ask(someId);`,
      "pass ask its question id as a string literal",
    ],
  ])("rejects %s", (_, source, message) => {
    expect(() => collect(source)).toThrow(WizardQuestionError);
    expect(() => collect(source)).toThrow(message);
  });
});

describe("WIZARD_QUESTIONS", () => {
  test("lists the questions every wizard shares and the ones only one asks", () => {
    expect(WIZARD_QUESTIONS.tracing.answer).toBe("boolean");
    expect(WIZARD_QUESTIONS["package-manager"].answer).toBe("choice");
    expect(WIZARD_QUESTIONS["mcp-editors"].values).toContain("cursor");
    expect(WIZARD_QUESTIONS["project-name"].answer).toBe("text");
  });
});
