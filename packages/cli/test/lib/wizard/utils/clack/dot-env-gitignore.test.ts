/**
 * `addDotEnvSentryBuildPluginFile` in a real directory: the auth token file is
 * always listed in `.gitignore`, so it cannot be committed.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@clack/prompts", () => ({
  log: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

import {
  addDotEnvSentryBuildPluginFile,
  SENTRY_DOT_ENV_FILE,
} from "../../../../../src/lib/wizard/utils/clack/index.js";

describe("addDotEnvSentryBuildPluginFile", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "wizard-dot-env-"));
    vi.spyOn(process, "cwd").mockReturnValue(tmpDir);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  const readGitignore = () => readFileSync(join(tmpDir, ".gitignore"), "utf8");

  it("creates .gitignore with the token file when there is none", async () => {
    await addDotEnvSentryBuildPluginFile("sntrys_token");

    expect(readGitignore()).toBe(
      `# Sentry Config File\n${SENTRY_DOT_ENV_FILE}\n`,
    );
    expect(readFileSync(join(tmpDir, SENTRY_DOT_ENV_FILE), "utf8")).toContain(
      "SENTRY_AUTH_TOKEN=sntrys_token",
    );
  });

  it("appends the token file to an existing .gitignore", async () => {
    writeFileSync(join(tmpDir, ".gitignore"), "node_modules\n");

    await addDotEnvSentryBuildPluginFile("sntrys_token");

    expect(readGitignore()).toBe(
      `node_modules\n\n# Sentry Config File\n${SENTRY_DOT_ENV_FILE}\n`,
    );
  });

  it("leaves .gitignore alone when it already lists the token file", async () => {
    const content = `node_modules\n${SENTRY_DOT_ENV_FILE}\n`;
    writeFileSync(join(tmpDir, ".gitignore"), content);

    await addDotEnvSentryBuildPluginFile("sntrys_token");

    expect(readGitignore()).toBe(content);
  });
});
