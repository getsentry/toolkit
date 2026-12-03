import { expect, it } from "vitest";
import {
  buildSearchEventsSuggestionPrompt,
  hasSuccessfulSearchValidation,
} from "./agent";
import { EVENT_QUERY_DESCRIPTIONS, EVENT_SEARCH_SYNTAX } from "./search-syntax";

it("identifies a passing validateSearch result", () => {
  expect(hasSuccessfulSearchValidation([])).toBe(false);
  expect(
    hasSuccessfulSearchValidation([
      { toolName: "datasetAttributes", output: { result: {} } },
    ]),
  ).toBe(false);
  expect(
    hasSuccessfulSearchValidation([
      { toolName: "validateSearch", output: { result: { valid: false } } },
    ]),
  ).toBe(false);
  expect(
    hasSuccessfulSearchValidation([
      { toolName: "validateSearch", output: { error: "API unavailable" } },
    ]),
  ).toBe(false);
  expect(
    hasSuccessfulSearchValidation([
      { toolName: "validateSearch", output: { result: { valid: true } } },
    ]),
  ).toBe(true);
});

it("accepts any successful validation among candidates checked in one step", () => {
  const passing = {
    toolName: "validateSearch",
    output: { result: { valid: true } },
  };
  const failing = {
    toolName: "validateSearch",
    output: { result: { valid: false } },
  };

  expect(hasSuccessfulSearchValidation([passing, failing])).toBe(true);
  expect(hasSuccessfulSearchValidation([failing, passing])).toBe(true);
  expect(hasSuccessfulSearchValidation([failing, failing])).toBe(false);
});

it("teaches the suggestion agent the syntax the tool teaches callers", () => {
  const prompt = (dataset: "logs" | "replays") =>
    buildSearchEventsSuggestionPrompt({
      ran: { query: "timeout" },
      dataset,
      problem: "It matched nothing.",
    });

  expect(prompt("logs")).toContain(EVENT_SEARCH_SYNTAX);
  expect(prompt("logs")).toContain(EVENT_QUERY_DESCRIPTIONS.logs);
  expect(prompt("replays")).not.toContain(EVENT_SEARCH_SYNTAX);
});
