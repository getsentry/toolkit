import { describe, expect, it } from "vitest";
import { buildProjectSetup } from "./project-setup";

describe("buildProjectSetup", () => {
  it("returns null without a known platform", () => {
    expect(buildProjectSetup(null, null)).toBeNull();
    expect(buildProjectSetup("not-a-platform", null)).toBeNull();
  });

  it("lists every supported signal when the features are unknown", () => {
    const setup = buildProjectSetup("javascript-nextjs", null);
    expect(setup?.platform).toBe("Next.js");
    expect(setup?.signals.map((signal) => signal.name)).toEqual([
      "Errors",
      "Traces",
      "Logs",
      "Metrics",
      "Session Replay",
    ]);
    expect(setup?.signals[0]).toMatchObject({
      recommended: true,
      docsUrl: setup?.docsUrl,
    });
  });

  it("drops signals the organization has not enabled", () => {
    const setup = buildProjectSetup("javascript-nextjs", ["ourlogs-enabled"]);
    expect(setup?.signals.map((signal) => signal.name)).toEqual([
      "Errors",
      "Traces",
      "Logs",
    ]);
  });
});
