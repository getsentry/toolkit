import { describe, expect, it } from "vitest";
import { EXPERIMENTAL_SCOPES, SCOPES } from "../../constants";
import {
  getUpstreamScopes,
  parseResourceMcpConstraints,
} from "./resource-scope";

describe("parseResourceMcpConstraints", () => {
  it("returns the organization for /mcp/:org", () => {
    expect(
      parseResourceMcpConstraints("https://mcp.sentry.dev/mcp/sentry"),
    ).toEqual({ organizationSlug: "sentry", projectSlug: null });
  });

  it("returns the organization and project for /mcp/:org/:project", () => {
    expect(
      parseResourceMcpConstraints(
        "https://mcp.sentry.dev/mcp/sentry/mcp-server/?utm_source=plugin",
      ),
    ).toEqual({ organizationSlug: "sentry", projectSlug: "mcp-server" });
  });

  it.each([
    "https://mcp.sentry.dev/mcp",
    "https://mcp.sentry.dev/mcp/",
    "https://mcp.sentry.dev/mcp/sentry/mcp-server/extra",
    "https://mcp.sentry.dev/sse/sentry",
    "https://mcp.sentry.dev/",
    "not a url",
  ])("returns null for %s", (resource) => {
    expect(parseResourceMcpConstraints(resource)).toBeNull();
  });
});

describe("getUpstreamScopes", () => {
  const scopes = Object.keys(SCOPES);
  const withExperimental = [...scopes, ...Object.keys(EXPERIMENTAL_SCOPES)];

  it.each([
    "https://mcp.sentry.dev/mcp?experimental=1",
    "https://mcp.sentry.dev/mcp/sentry?experimental=1",
  ])("adds the experimental scopes for %s", (resource) => {
    expect(getUpstreamScopes(resource)).toEqual(withExperimental);
  });

  it.each([
    undefined,
    null,
    "https://mcp.sentry.dev/mcp",
    "https://mcp.sentry.dev/mcp?experimental=0",
    "https://mcp.sentry.dev/mcp/sentry/mcp-server?experimental=1",
    "not a url",
  ])("requests only the default scopes for %s", (resource) => {
    expect(getUpstreamScopes(resource)).toEqual(scopes);
  });
});
