/**
 * The JSON Schema of a `sentry wizard --answers` file: one property per
 * question, typed by its kind of answer.
 */

import { describe, expect, it } from "vitest";
import { WIZARD_QUESTIONS } from "../../../../src/generated/wizard-questions.js";
import {
  WIZARD_ANSWERS_SCHEMA_URL,
  wizardAnswersSchema,
} from "../../../../src/lib/wizard/utils/answers-schema.js";

describe("wizardAnswersSchema", () => {
  const schema = wizardAnswersSchema({
    tracing: { answer: "boolean", question: "Tracing?" },
    "build-tool": {
      answer: "choice",
      question: "Which tool?",
      values: ["vite", "webpack"],
    },
    "package-manager": { answer: "choice", question: "Package manager?" },
    "mcp-editors": {
      answer: "choices",
      question: "Editors?",
      values: ["cursor"],
    },
    "project-name": { answer: "text", question: "Name?", only: "nextjs" },
  });

  it("types each answer by its question's kind", () => {
    expect(schema["properties"]).toEqual({
      $schema: { type: "string" },
      tracing: { description: "Tracing?", type: "boolean" },
      "build-tool": { description: "Which tool?", enum: ["vite", "webpack"] },
      "package-manager": {
        description: "Package manager?",
        type: ["string", "number", "boolean"],
      },
      "mcp-editors": {
        description: "Editors?",
        type: "array",
        items: { enum: ["cursor"] },
      },
      "project-name": { description: "Name? (nextjs only)", type: "string" },
    });
  });

  it("rejects ids no wizard asks, and names where the docs serve it", () => {
    expect(schema).toMatchObject({
      $id: WIZARD_ANSWERS_SCHEMA_URL,
      type: "object",
      additionalProperties: false,
    });
  });

  it("has a property for every question", () => {
    const properties = wizardAnswersSchema(WIZARD_QUESTIONS)[
      "properties"
    ] as Record<string, unknown>;
    expect(Object.keys(properties)).toEqual([
      "$schema",
      ...Object.keys(WIZARD_QUESTIONS),
    ]);
  });
});
