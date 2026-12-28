/**
 * Tests for answers to wizard questions: how a prompt returns the answer a
 * flag or the `--answers` file gave instead of asking, and what it does with
 * an answer that doesn't fit the question.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  select: vi.fn(),
  multiselect: vi.fn(),
  text: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@clack/prompts", () => ({
  confirm: mocks.confirm,
  select: mocks.select,
  multiselect: mocks.multiselect,
  text: mocks.text,
  log: { info: mocks.info, warn: mocks.warn },
}));

import { ValidationError } from "../../../../src/lib/errors.js";
import {
  howToAnswer,
  parseWizardAnswers,
  setWizardAnswers,
} from "../../../../src/lib/wizard/utils/answers.js";
import {
  clack,
  terminal,
} from "../../../../src/lib/wizard/utils/clack/prompts.js";

const PACKAGE_MANAGERS = [
  { value: { name: "npm" }, label: "NPM" },
  { value: { name: "pnpm" }, label: "PNPM" },
];

describe("a prompt whose question was answered", () => {
  afterEach(() => {
    setWizardAnswers({});
    vi.clearAllMocks();
  });

  it("asks when nothing answered it, without passing the id to clack", async () => {
    mocks.confirm.mockResolvedValue(true);

    await expect(
      clack.confirm({ id: "reduce-pii", message: "Continue?" }),
    ).resolves.toBe(true);
    expect(mocks.confirm).toHaveBeenCalledWith({ message: "Continue?" });
  });

  it("returns a yes/no answer and logs the flag that gave it", async () => {
    setWizardAnswers({ "reduce-pii": false });

    await expect(
      clack.confirm({ id: "reduce-pii", message: "Continue?" }),
    ).resolves.toBe(false);
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringMatching(/^Continue\? .*no.* \(--no-reduce-pii\)$/),
    );
  });

  it("picks an option by its value, and an object-valued option by its label in any case", async () => {
    setWizardAnswers({}, { "build-tool": "vite", "package-manager": "pnpm" });

    await expect(
      clack.select({
        id: "build-tool",
        message: "Which tool?",
        options: [
          { value: "webpack", label: "Webpack" },
          { value: "vite", label: "Vite" },
        ],
      }),
    ).resolves.toBe("vite");
    await expect(
      clack.select({
        id: "package-manager",
        message: "Please select your package manager.",
        options: PACKAGE_MANAGERS,
      }),
    ).resolves.toBe(PACKAGE_MANAGERS[1]?.value);
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringMatching(/^Which tool\? .*Vite.* \(--answers\)$/),
    );
  });

  it("returns the values of the options a multiselect answer lists", async () => {
    setWizardAnswers({}, { "mcp-editors": ["vscode", "cursor"] });

    await expect(
      clack.multiselect({
        id: "mcp-editors",
        message: "Which editors?",
        options: [
          { value: "cursor", label: "Cursor" },
          { value: "vscode", label: "VS Code" },
          { value: "other", label: "Other" },
        ],
      }),
    ).resolves.toEqual(["vscode", "cursor"]);
  });

  it("runs a text prompt's validation on the answer", async () => {
    const validate = (value: string) =>
      value.trim() ? undefined : "Please enter a project name.";
    setWizardAnswers({}, { "project-name": "my-app" });

    await expect(
      clack.text({ id: "project-name", message: "Name?", validate }),
    ).resolves.toBe("my-app");

    setWizardAnswers({}, { "project-name": " " });
    await expect(
      clack.text({ id: "project-name", message: "Name?", validate }),
    ).rejects.toThrow(
      'The answer to "project-name" was not accepted: Please enter a project name.',
    );
  });

  it("rejects an option none of the prompt's options has, listing them", async () => {
    setWizardAnswers({}, { "package-manager": "bun" });

    await expect(
      clack.select({
        id: "package-manager",
        message: "Please select your package manager.",
        options: PACKAGE_MANAGERS,
      }),
    ).rejects.toThrow(
      new ValidationError(
        'The answer to "package-manager" must be one of: "NPM", "PNPM".',
        "answers",
      ),
    );
  });

  it("fails when the flow asks again a question it answered, instead of looping on a rejected answer", async () => {
    // `configureSentryCLI` asks for the artifacts path until it exists; a
    // given path that doesn't exist would be returned forever.
    setWizardAnswers({}, { "build-artifacts-path": "./missing" });
    const ask = () =>
      clack.text({
        id: "build-artifacts-path",
        message: "Where are your build artifacts located?",
      });

    await expect(ask()).resolves.toBe("./missing");
    await expect(ask()).rejects.toThrow(
      'The answer to "build-artifacts-path" (./missing) didn\'t work, and the wizard asked again.',
    );
  });

  it("returns a yes/no answer every time its question is asked", async () => {
    setWizardAnswers({ "update-packages": false });
    const ask = () =>
      clack.confirm({ id: "update-packages", message: "Update it?" });

    await expect(ask()).resolves.toBe(false);
    await expect(ask()).resolves.toBe(false);
  });
});

describe("a prompt whose answer the wizard found", () => {
  const ask = () =>
    clack.confirm({
      id: "uses-ci",
      message: "Using CI?",
      inferred: { value: true, because: "found .gitlab-ci.yml" },
    });

  afterEach(() => {
    setWizardAnswers({});
    vi.clearAllMocks();
  });

  it("returns it and logs why, instead of asking", async () => {
    await expect(ask()).resolves.toBe(true);
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.info).toHaveBeenCalledWith(
      "Using CI? yes (found .gitlab-ci.yml)",
    );
  });

  it("returns the given answer instead", async () => {
    setWizardAnswers({ "uses-ci": false });

    await expect(ask()).resolves.toBe(false);
  });
});

describe("a step only a person at a terminal can do", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("is asked at a terminal", async () => {
    vi.spyOn(terminal, "attached").mockReturnValue(true);
    mocks.select.mockResolvedValue(true);

    await expect(
      clack.atTerminal.select({
        followUp: "Add the code above to vite.config.ts.",
        message: "Did you copy the snippet above?",
        options: [{ value: true, label: "Yes" }],
      }),
    ).resolves.toBe(true);
    expect(mocks.select).toHaveBeenCalledWith({
      message: "Did you copy the snippet above?",
      options: [{ value: true, label: "Yes" }],
    });
  });

  it("is logged as a follow-up without a terminal, instead of asking", async () => {
    vi.spyOn(terminal, "attached").mockReturnValue(false);

    await expect(
      clack.atTerminal.select({
        followUp: "Add the code above to vite.config.ts.",
        message: "Did you copy the snippet above?",
        options: [{ value: true, label: "Yes" }],
      }),
    ).resolves.toBeUndefined();
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.warn).toHaveBeenCalledWith(
      "Follow-up: Add the code above to vite.config.ts.",
    );
  });
});

describe("parseWizardAnswers", () => {
  it("skips the $schema key, which names the file's JSON Schema", () => {
    expect(
      parseWizardAnswers(
        '{"$schema": "https://cli.sentry.dev/schemas/wizard-answers.json", "tracing": true}',
      ),
    ).toEqual({ tracing: true });
  });

  it("accepts an option of a prompt whose options are computed, for the prompt to check", () => {
    expect(
      parseWizardAnswers('{"package-manager": "pnpm", "mcp-editors": []}'),
    ).toEqual({ "package-manager": "pnpm", "mcp-editors": [] });
  });

  it("rejects a multiselect answer that isn't a list", () => {
    expect(() => parseWizardAnswers('{"mcp-editors": "cursor"}')).toThrow(
      'The answer to "mcp-editors" must be a list of: "cursor"',
    );
  });
});

describe("howToAnswer", () => {
  it("names the flags of a yes/no question and the --answers file for the rest", () => {
    expect(howToAnswer("tracing")).toBe("pass --tracing or --no-tracing");
    expect(howToAnswer("package-manager")).toBe(
      'answer "package-manager" in an --answers file',
    );
  });

  it("names --force for the git questions, which have no flag of their own", () => {
    expect(howToAnswer("force")).toBe("pass --force");
  });
});
