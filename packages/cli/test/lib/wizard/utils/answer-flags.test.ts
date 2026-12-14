/**
 * The `sentry wizard` flags generated for yes/no questions only shrink.
 *
 * Every yes/no question a wizard asks gets a `--<id>`/`--no-<id>` flag, so a
 * new question grows `sentry wizard --help`. Before adding one, reuse the id
 * of a question that means the same, the most similar of which the failure
 * lists; infer the answer from the project (the prompt's `inferred`); or ask
 * a step only a person can do with `clack.atTerminal`. To add the flag anyway,
 * add its id to `FROZEN`. Delete an id here when its question goes away.
 */

import { describe, expect, test } from "vitest";
import { WIZARD_QUESTIONS } from "../../../../src/generated/wizard-questions.js";
import { WIZARD_YES_NO_IDS } from "../../../../src/lib/wizard/utils/answers.js";

const FROZEN: readonly string[] = [
  "tracing",
  "replay",
  "logs",
  "profiling",
  "feedback",
  "instrumentation-api",
  "example-page",
  "example-component",
  "pod-install",
  "update-packages",
  "run-formatters",
  "mcp",
  "continue-unsupported",
  "modify-config",
  "install-package",
  "build-command-confirmed",
  "add-package-override",
  "enable-source-maps",
  "fastlane",
  "has-tool-config",
  "nuxt-4",
  "react-router-reveal",
  "reduce-pii",
  "tunnel-route",
  "upload-after-build",
  "use-detected-build-folder",
  "uses-ci",
  "wrangler-setup",
];

/** Words too common in the questions to tell two of them apart. */
const COMMON_WORDS = new Set([
  "a",
  "an",
  "and",
  "anyway",
  "are",
  "be",
  "can",
  "do",
  "does",
  "for",
  "in",
  "is",
  "it",
  "of",
  "or",
  "should",
  "so",
  "that",
  "the",
  "this",
  "to",
  "want",
  "wizard",
  "would",
  "you",
  "your",
]);

/** The distinct words of `text`, leaving out common ones. */
function words(text: string): Set<string> {
  return new Set(
    (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
      (word) => !COMMON_WORDS.has(word),
    ),
  );
}

/** How many words `a` and `b` share, out of all their words: 0 to 1. */
function similarity(a: string, b: string): number {
  const left = words(a);
  const right = words(b);
  const shared = [...left].filter((word) => right.has(word)).length;
  return shared / (left.size + right.size - shared || 1);
}

/** The question `id` asks. */
function questionOf(id: string): string {
  return (
    (WIZARD_QUESTIONS as Record<string, { question: string }>)[id]?.question ??
    id
  );
}

/** Each new flag with the frozen questions most like it. */
function explainNew(ids: readonly string[]): string[] {
  return ids.map((id) => {
    const closest = FROZEN.map((other) => ({
      other,
      score: similarity(questionOf(id), questionOf(other)),
    }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map(({ other, score }) => `${other} (${score.toFixed(2)})`);
    return `--${id}: "${questionOf(id)}"; most similar: ${closest.join(", ") || "none"}`;
  });
}

describe("sentry wizard answer flags", () => {
  const current: readonly string[] = WIZARD_YES_NO_IDS;

  test("adds no flag", () => {
    // See the module comment for what to do instead of adding a flag.
    expect(explainNew(current.filter((id) => !FROZEN.includes(id)))).toEqual(
      [],
    );
  });

  test("FROZEN drops each flag that is gone", () => {
    expect(FROZEN.filter((id) => !current.includes(id))).toEqual([]);
  });
});
