/**
 * Release Deploy Command Tests
 */

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
  type MockInstance,
} from "vitest";
import { run } from "@stricli/core";
import { app } from "../../../src/app.js";
import { deployCommand } from "../../../src/commands/release/deploy.js";
import type { SentryContext } from "../../../src/context.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import type { SentryDeploy } from "../../../src/types/index.js";
import { useTestConfigDir, loadCommand } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

useTestConfigDir("release-deploy-");

const sampleDeploy: SentryDeploy = {
  id: "42",
  environment: "production",
  dateStarted: null,
  dateFinished: "2025-01-01T12:00:00Z",
  name: null,
  url: null,
};

function createMockContext(cwd = "/tmp") {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  const stderrWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite },
      stderr: { write: stderrWrite },
      cwd,
    },
    stdoutWrite,
    stderrWrite,
  };
}

describe("release deploy", () => {
  let createRelaseDeploySpy: MockInstance<
    (typeof apiClient)["createReleaseDeploy"]
  >;
  let resolveOrgSpy: MockInstance<(typeof resolveTarget)["resolveOrg"]>;

  beforeEach(() => {
    createRelaseDeploySpy = vi.spyOn(apiClient, "createReleaseDeploy");
    resolveOrgSpy = vi.spyOn(resolveTarget, "resolveOrg");
  });

  afterEach(() => {
    createRelaseDeploySpy.mockRestore();
    resolveOrgSpy.mockRestore();
  });

  test("creates a deploy with environment positional", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    createRelaseDeploySpy.mockResolvedValue(sampleDeploy);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(deployCommand);
    await func.call(context, { json: true }, "my-org/1.0.0", "production");

    expect(createRelaseDeploySpy).toHaveBeenCalledWith("my-org", "1.0.0", {
      environment: "production",
    });
    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed.environment).toBe("production");
  });

  test("renders a deploy response without an environment", async () => {
    // Sentry always returns `environment`, but Sentry-compatible servers and
    // local mocks can omit it.
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    const { environment: _, ...deployWithoutEnvironment } = sampleDeploy;
    createRelaseDeploySpy.mockResolvedValue(
      deployWithoutEnvironment as SentryDeploy,
    );

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(deployCommand);
    await func.call(context, { json: false }, "my-org/1.0.0", "production");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("Deploy Created");
  });

  describe("numeric id from a Sentry-compatible server", () => {
    // Sentry sends `id` as a string, but Sentry-compatible servers such as
    // GlitchTip send a number (CLI-625).
    const numericIdDeploy = {
      ...sampleDeploy,
      id: 42,
      dateFinished: null,
    } as unknown as SentryDeploy;

    test("renders human output", async () => {
      resolveOrgSpy.mockResolvedValue({ org: "my-org" });
      createRelaseDeploySpy.mockResolvedValue(numericIdDeploy);

      const { context, stdoutWrite } = createMockContext();
      const func = await loadCommand(deployCommand);
      await func.call(context, { json: false }, "my-org/1.0.0", "production");

      const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
      expect(output).toContain("Deploy Created");
      expect(output).toMatch(/ID\s+│\s+42\s+│/);
      expect(output).toMatch(/Name\s+│\s+—\s+│/);
      expect(output).toMatch(/Finished\s+│\s+—\s+│/);
    });

    test("keeps the id as sent in --json output", async () => {
      resolveOrgSpy.mockResolvedValue({ org: "my-org" });
      createRelaseDeploySpy.mockResolvedValue(numericIdDeploy);

      const { context, stdoutWrite } = createMockContext();
      const func = await loadCommand(deployCommand);
      await func.call(context, { json: true }, "my-org/1.0.0", "production");

      const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
      expect(JSON.parse(output)).toMatchObject({
        id: 42,
        name: null,
        url: null,
        dateStarted: null,
        dateFinished: null,
      });
    });
  });

  test("passes deploy name as third positional", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    createRelaseDeploySpy.mockResolvedValue({
      ...sampleDeploy,
      name: "Deploy #42",
    });

    const { context } = createMockContext();
    const func = await loadCommand(deployCommand);
    // Multi-word deploy names are passed as a single quoted positional.
    await func.call(context, { json: true }, "1.0.0", "staging", "Deploy #42");

    expect(createRelaseDeploySpy).toHaveBeenCalledWith(
      "my-org",
      "1.0.0",
      expect.objectContaining({ environment: "staging", name: "Deploy #42" }),
    );
  });

  test("passes --url flag", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    createRelaseDeploySpy.mockResolvedValue(sampleDeploy);

    const { context } = createMockContext();
    const func = await loadCommand(deployCommand);
    await func.call(
      context,
      { url: "https://example.com", json: true },
      "1.0.0",
      "production",
    );

    expect(createRelaseDeploySpy).toHaveBeenCalledWith(
      "my-org",
      "1.0.0",
      expect.objectContaining({
        environment: "production",
        url: "https://example.com",
      }),
    );
  });

  describe("--started and --finished (CLI-252)", () => {
    /** Run `release deploy` through Stricli, so the flags are parsed. */
    async function runDeploy(...flags: string[]) {
      const { context, stderrWrite } = createMockContext();
      const sentryContext = {
        ...context,
        // Stricli writes argument errors to process.stderr
        process: { ...process, exitCode: undefined, stderr: context.stderr },
        env: process.env,
        homeDir: "/tmp",
        configDir: "/tmp",
        stdin: process.stdin,
      } as unknown as SentryContext;
      await run(
        app,
        ["release", "deploy", "my-org/1.0.0", "production", "--json", ...flags],
        sentryContext,
      );
      return {
        exitCode: sentryContext.process.exitCode,
        stderr: stderrWrite.mock.calls.map((c) => String(c[0])).join(""),
      };
    }

    test.each([
      ["Unix seconds", "1700000000", "1700000060"],
      ["Unix milliseconds", "1700000000000", "1700000060000"],
      ["ISO 8601", "2023-11-14T22:13:20Z", "2023-11-14T23:14:20+01:00"],
      [
        "RFC 2822",
        "Tue, 14 Nov 2023 22:13:20 +0000",
        "Tue, 14 Nov 2023 22:14:20 +0000",
      ],
    ])("sends %s as ISO 8601", async (_format, started, finished) => {
      resolveOrgSpy.mockResolvedValue({ org: "my-org" });
      createRelaseDeploySpy.mockResolvedValue(sampleDeploy);

      await runDeploy("--started", started, "--finished", finished);

      expect(createRelaseDeploySpy).toHaveBeenCalledWith("my-org", "1.0.0", {
        environment: "production",
        dateStarted: "2023-11-14T22:13:20.000Z",
        dateFinished: "2023-11-14T22:14:20.000Z",
      });
    });

    test.each([["--started"], ["--finished"]])(
      "rejects an invalid %s before calling the API",
      async (flag) => {
        const { exitCode, stderr } = await runDeploy(flag, "yesterday");

        expect(exitCode).not.toBe(0);
        expect(stderr).toContain("Invalid timestamp 'yesterday'");
        expect(createRelaseDeploySpy).not.toHaveBeenCalled();
      },
    );
  });

  test("throws when missing environment", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(deployCommand);

    await expect(func.call(context, { json: false }, "1.0.0")).rejects.toThrow(
      "Environment is required",
    );
  });

  test("throws when no args provided", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(deployCommand);

    await expect(func.call(context, { json: false })).rejects.toThrow(
      "Release version is required",
    );
  });
});
