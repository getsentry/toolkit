/**
 * Platform Detect Command Tests
 *
 * Tests for the `sentry platform detect` command in
 * src/commands/platform/detect.ts, on a project written to a temp directory.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { detectCommand } from "../../../src/commands/platform/detect.js";
import type { SentryContext } from "../../../src/context.js";
import { ValidationError } from "../../../src/lib/errors.js";
import { loadCommand, useTestConfigDir } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

useTestConfigDir("platform-detect-");

let projectDir: string;

function writeProject(files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(projectDir, path)), { recursive: true });
    writeFileSync(join(projectDir, path), content);
  }
}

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
      cwd: projectDir,
      homeDir: "/tmp",
      configDir: "/tmp",
    },
    stdoutWrite,
  };
}

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), "platform-detect-project-"));
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      Response.json({
        "javascript-nextjs": {
          sdk: "sentry.javascript.nextjs",
          latest: { canonical: "npm:@sentry/nextjs", version: "11.0.0" },
        },
      }),
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(projectDir, { recursive: true, force: true });
});

describe("platform detect", () => {
  test("--json lists each app's candidates with SDK, wizard and evidence", async () => {
    writeProject({
      "apps/web/package.json": JSON.stringify({
        dependencies: { next: "15", react: "19", "@sentry/nextjs": "10" },
      }),
      "apps/web/next.config.ts": "export default {};\n",
    });
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(detectCommand);
    await func.call(context, { json: true });

    const output = JSON.parse(stdoutWrite.mock.calls.map((c) => c[0]).join(""));
    expect(output.path).toBe(projectDir);
    const [app] = output.apps;
    expect(app.path).toBe("apps/web");
    expect(app.sentrySdks).toEqual(["@sentry/nextjs"]);
    expect(app.platforms).toEqual(["javascript-nextjs"]);
    expect(app.candidates[0]).toMatchObject({
      platform: "javascript-nextjs",
      sdk: "sentry.javascript.nextjs",
      package: "npm:@sentry/nextjs",
      wizard: "nextjs",
      level: "high",
      evidence: ["next in apps/web/package.json", "apps/web/next.config.ts"],
    });
  });

  test("human output shows the app and its platform", async () => {
    writeProject({
      "apps/web/package.json": JSON.stringify({ dependencies: { next: "15" } }),
    });
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(detectCommand);
    await func.call(context, { json: false }, "apps");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("web");
    expect(output).toContain("javascript-next");
    expect(output).toContain("next in");
  });

  test("rejects a path that isn't a directory", async () => {
    writeProject({ "file.txt": "" });
    const { context } = createMockContext();
    const func = await loadCommand(detectCommand);
    await expect(
      func.call(context, { json: false }, "file.txt"),
    ).rejects.toThrow(ValidationError);
  });
});
