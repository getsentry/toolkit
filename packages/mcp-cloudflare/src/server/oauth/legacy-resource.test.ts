import { describe, expect, it } from "vitest";
import { legacyResourceTarget } from "./legacy-resource";

const requestUrl = new URL("https://mcp.sentry.dev/oauth/token");

describe("legacyResourceTarget", () => {
  it.each([
    "https://mcp.sentry.dev/mcp?utm_source=plugin",
    "https://mcp.sentry.dev/mcp/",
    "https://mcp.sentry.dev/mcp/sentry",
    "https://mcp.sentry.dev/mcp/sentry/backend?experimental=1",
    "https://mcp.sentry.dev",
  ])("moves %s onto the provider resource", (stored) => {
    expect(legacyResourceTarget(stored, requestUrl)).toBe(
      "https://mcp.sentry.dev/mcp",
    );
  });

  it("moves a list of MCP URLs", () => {
    expect(
      legacyResourceTarget(
        ["https://mcp.sentry.dev/mcp", "https://mcp.sentry.dev/mcp/sentry"],
        requestUrl,
      ),
    ).toBe("https://mcp.sentry.dev/mcp");
  });

  it.each([
    ["the provider resource", "https://mcp.sentry.dev/mcp"],
    ["no resource", undefined],
    ["another origin", "https://other.example/mcp"],
    ["plain http", "http://mcp.sentry.dev/mcp"],
    ["another path", "https://mcp.sentry.dev/api"],
    ["a deeper MCP path", "https://mcp.sentry.dev/mcp/a/b/c"],
    [
      "a list with another origin",
      ["https://mcp.sentry.dev/mcp", "https://other.example/mcp"],
    ],
    ["an empty list", []],
  ])("leaves %s alone", (_name, stored) => {
    expect(legacyResourceTarget(stored, requestUrl)).toBeUndefined();
  });
});
