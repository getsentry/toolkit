import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addSentryInit } from "../../../../src/lib/wizard/react-native/javascript.js";
import { terminal } from "../../../../src/lib/wizard/utils/clack/prompts.js";

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  success: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@clack/prompts", () => ({
  select: mocks.select,
  isCancel: () => false,
  log: { step: vi.fn(), success: mocks.success, warn: mocks.warn },
}));

describe("addSentryInit", () => {
  const originalCwd = process.cwd();
  let dir: string;
  let appPath: string;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    dir = mkdtempSync(join(tmpdir(), "rn-wizard-"));
    process.chdir(dir);
    appPath = join(dir, "App.js");
    mocks.select.mockResolvedValue(true);
    vi.spyOn(terminal, "attached").mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  it("shows manual instructions instead of reporting success when the app file has no import", async () => {
    const source = `const React = require("react")\nmodule.exports = () => null\n`;
    writeFileSync(appPath, source);

    await addSentryInit({ dsn: "dsn" });

    expect(readFileSync(appPath, "utf-8")).toBe(source);
    expect(mocks.select).toHaveBeenCalledOnce();
    expect(mocks.success).not.toHaveBeenCalled();
  });
});
