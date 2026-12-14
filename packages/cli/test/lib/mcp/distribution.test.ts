import { afterEach, describe, expect, test, vi } from "vitest";

afterEach(() => {
  vi.resetModules();
});

describe("getMcpDistribution", () => {
  test("is cli for `sentry mcp`", async () => {
    const { getMcpDistribution } =
      await import("../../../src/lib/mcp/server.js");
    expect(getMcpDistribution()).toBe("cli");
  });

  test("is stdio for @sentry/mcp-server", async () => {
    const { setAppIdentity } = await import("../../../src/lib/app-identity.js");
    setAppIdentity({ name: "sentry-mcp", packageName: "@sentry/mcp-server" });
    const { getMcpDistribution } =
      await import("../../../src/lib/mcp/server.js");
    expect(getMcpDistribution()).toBe("stdio");
  });
});
