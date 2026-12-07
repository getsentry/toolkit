/**
 * Runs in its own file, without mocking `Sentry.init`, so the SDK starts on
 * its default stack-based context strategy, as `sentry mcp` does.
 */

// oxlint-disable-next-line sentry-cli/no-namespace-import -- inspect the SDK's active client
import * as Sentry from "@sentry/node";
import { getCombinedScopeData } from "@sentry/core";
import { afterEach, expect, test } from "vitest";
import { setAuthToken } from "../../../src/lib/db/auth.js";
import { setUserInfo } from "../../../src/lib/db/user.js";
import type { McpServerConfig } from "../../../src/lib/mcp/config.js";
import { initMcpTelemetry } from "../../../src/lib/mcp/server.js";
import { useEnvSandbox, useTestConfigDir } from "../../helpers.js";

useTestConfigDir("mcp-telemetry-scope-");
useEnvSandbox(["SENTRY_CLI_NO_TELEMETRY", "SENTRY_DSN"]);

afterEach(async () => {
  await Sentry.getClient()?.close(0);
  // v11 removed Scope.clear(); reset only the state these tests check.
  Sentry.getGlobalScope().setUser(null);
});

const config: McpServerConfig = {
  sentryHost: "sentry.io",
  sentryProtocol: "https",
  agentProviderFromFlag: false,
  experimental: false,
  finalSkills: new Set(),
  disabledSkills: [],
};

test("binds the client when init runs inside the command's pre-init span", async () => {
  // Disabled, so the client never sends; it is still created and bound.
  // Disabled, so the client never sends; it is still created and bound.
  process.env["SENTRY_CLI_NO_TELEMETRY"] = "1";
  // `buildCommand` wraps every command in a `withTracing("exec")` span.
  await Sentry.startSpan({ name: "exec", onlyIfParent: true }, async () => {
    await Promise.resolve();
    initMcpTelemetry(config);
  });

  expect(Sentry.getClient()).toBeDefined();
});

// `init` applies `initialScope` to the `exec` span's fork, which the spans of
// later tool calls never see.
test("tool call spans carry the stored user and server context", async () => {
  process.env["SENTRY_CLI_NO_TELEMETRY"] = "1";
  setAuthToken("token");
  setUserInfo({ userId: "12345", email: "user@example.com" });
  await Sentry.startSpan({ name: "exec", onlyIfParent: true }, async () => {
    await Promise.resolve();
    initMcpTelemetry(config);
  });

  const scope = Sentry.startNewTrace(() =>
    Sentry.startSpan({ name: "tools/call whoami", op: "mcp.server" }, () =>
      getCombinedScopeData(
        Sentry.getIsolationScope(),
        Sentry.getCurrentScope(),
      ),
    ),
  );
  expect(scope.user).toEqual({ id: "12345", email: "user@example.com" });
  expect(scope.attributes).toMatchObject({ "app.transport": "stdio" });
});
