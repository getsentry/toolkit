import { describe, expect, it } from "vitest";
import { getFieldRecoveryHints, getTagCollisionHint } from "./field-hints";

describe("getTagCollisionHint", () => {
  it("returns a tags[key] hint when a custom string tag collides with a typed built-in key", () => {
    const hint = getTagCollisionHint(
      "is:unresolved project.id:acme-web",
      "Error parsing search query: project.id: Invalid number: acme-web. Expected number then optional k, m, or b suffix (e.g. 500k).",
    );
    expect(hint).toContain("tags[project.id]:<value>");
  });

  it("handles negated tag filters", () => {
    const hint = getTagCollisionHint(
      "!project.id:acme-web",
      "Error parsing search query: project.id: Invalid number: acme-web.",
    );
    expect(hint).toContain("tags[project.id]:<value>");
  });

  it("does not trigger for numeric comparison operators", () => {
    const hint = getTagCollisionHint(
      "is:unresolved userCount:>lots",
      "Error parsing search query: userCount: Invalid number: lots.",
    );
    expect(hint).toBeNull();
  });

  it("does not trigger when already wrapped in tags[...]", () => {
    const hint = getTagCollisionHint(
      "is:unresolved tags[project.id]:acme-web",
      "Error parsing search query: project.id: Invalid number: acme-web.",
    );
    expect(hint).toBeNull();
  });
});

describe("getFieldRecoveryHints", () => {
  it("includes the tag collision hint for the errors dataset", () => {
    const hints = getFieldRecoveryHints({
      dataset: "errors",
      fields: ["title"],
      sort: "-timestamp",
      query: "project.id:acme-web",
      detail:
        "Error parsing search query: project.id: Invalid number: acme-web.",
    });
    expect(hints.some((h) => h.includes("tags[project.id]:<value>"))).toBe(
      true,
    );
  });
});
