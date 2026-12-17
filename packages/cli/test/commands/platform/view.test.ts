/**
 * Platform View Command Tests
 *
 * Tests for the `sentry platform view` command in
 * src/commands/platform/view.ts.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { viewCommand } from "../../../src/commands/platform/view.js";
import type { SentryContext } from "../../../src/context.js";
import { ResolutionError } from "../../../src/lib/errors.js";
import { loadCommand, useTestConfigDir } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

useTestConfigDir("platform-view-");

function createMockContext(): {
  context: SentryContext;
  stdoutWrite: ReturnType<typeof vi.fn>;
} {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      process,
      env: process.env,
      stdout: { write: stdoutWrite },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      stdin: process.stdin,
      cwd: "/tmp",
      homeDir: "/tmp",
      configDir: "/tmp",
    },
    stdoutWrite,
  };
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      Response.json({
        "javascript-nextjs": {
          sdk: "sentry.javascript.nextjs",
          latest: { canonical: "npm:@sentry/nextjs", version: "11.0.0" },
        },
        "javascript-react": {
          sdk: "sentry.javascript.react",
          latest: { canonical: "npm:@sentry/react", version: "11.0.0" },
        },
      }),
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("platform view", () => {
  test("shows the platform's SDK, package and wizard", async () => {
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(context, { json: false, web: false }, "javascript-nextjs");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("sentry.javascript.nextjs");
    expect(output).toContain("npm:@sentry/nextjs");
    expect(output).toContain("sentry wizard nextjs");
  });

  test("--json outputs the platform", async () => {
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(context, { json: true, web: false }, "javascript-react");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(JSON.parse(output)).toEqual({
      platform: "javascript-react",
      sdk: "sentry.javascript.react",
      package: "npm:@sentry/react",
      version: "11.0.0",
      repoUrl: null,
      docsUrl: null,
      wizard: null,
    });
  });

  test("suggests close platforms for an unknown one", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);

    const err = await func
      .call(context, { json: false, web: false }, "nextjs")
      .catch((e: Error) => e);

    expect(err).toBeInstanceOf(ResolutionError);
    expect((err as ResolutionError).message).toContain("javascript-nextjs");
  });
});
