import { describe, expect, test } from "vitest";
import {
  findRepeatedText,
  formatDescription,
} from "../../script/command-descriptions.js";

describe("formatDescription", () => {
  test("keeps the layout of indented lines in a code block", () => {
    expect(
      formatDescription(
        "Channels:\n  stable   (default)\n    also <latest>\nMore.",
      ),
    ).toBe(
      "Channels:\n\n```text\nstable   (default)\n  also <latest>\n```\n\nMore.",
    );
  });

  test("escapes placeholders and asterisks, but not in code spans", () => {
    expect(formatDescription("Pass <org>/ or `<org>/*`, like a* or b*.")).toBe(
      "Pass &lt;org>/ or `<org>/*`, like a\\* or b\\*.",
    );
  });

  test("keeps a list with continuation lines", () => {
    const list = "- Adds the directory\n  to PATH\n- Installs completions";
    expect(formatDescription(list)).toBe(list);
  });
});

describe("findRepeatedText", () => {
  const description =
    "The file takes the attachment's name. An existing file is replaced only with --force.";
  const repeated = "An existing file is replaced only with `--force`.";

  test.each([
    ["a paragraph", repeated],
    ["a wrapped line", repeated.replace("file is", "file\nis")],
    ["a list item", `- First\n- ${repeated}`],
    ["a table cell", `| Flag | Use |\n|---|---|\n| x | ${repeated} |`],
    ["a quote", `> ${repeated}`],
    ["other capitals", repeated.toUpperCase()],
  ])("finds a repeat in %s", (_name, fragment) => {
    expect(findRepeatedText(fragment, description)).toHaveLength(1);
  });

  test.each([
    ["seven shared words", "An existing file is replaced only with care."],
    ["a code block", `\`\`\`\n${repeated}\n\`\`\``],
    [
      "words split over two items",
      "- An existing file is\n- replaced only with force",
    ],
  ])("allows %s", (_name, fragment) => {
    expect(findRepeatedText(fragment, description)).toEqual([]);
  });
});
