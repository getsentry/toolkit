/**
 * `runPrettierIfInstalled` in a real git repository: which paths it hands
 * to Prettier.
 */

import { EventEmitter } from "node:events";
import { execSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("node:child_process", async (importActual) => ({
  ...(await importActual<typeof import("node:child_process")>()),
  spawn: mocks.spawn,
}));

vi.mock("@clack/prompts", () => ({
  confirm: vi.fn().mockResolvedValue(true),
  isCancel: () => false,
  spinner: () => ({ start: vi.fn(), stop: vi.fn() }),
  log: { warn: mocks.warn, info: vi.fn(), success: vi.fn() },
}));

import { runPrettierIfInstalled } from "../../../../../src/lib/wizard/utils/clack/index.js";

describe("runPrettierIfInstalled", () => {
  const originalCwd = process.cwd();
  let dir: string;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.spawn.mockImplementation(() => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit("close", 0));
      return child;
    });

    dir = mkdtempSync(join(tmpdir(), "wizard-prettier-"));
    process.chdir(dir);
    writeFileSync(
      "package.json",
      JSON.stringify({ devDependencies: { prettier: "2.8.8" } }),
    );
    writeFileSync("App.tsx", "");
    writeFileSync("old.js", "");
    execSync(
      "git init -q && git add -A && git -c user.name=t -c user.email=t@t commit -qm init",
    );
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  it("passes changed and untracked files, but not untracked directories or deleted files", async () => {
    writeFileSync("App.tsx", "// changed\n");
    unlinkSync("old.js");
    mkdirSync("ios/App.xcworkspace", { recursive: true });
    writeFileSync("ios/App.xcworkspace/contents.xcworkspacedata", "");
    writeFileSync("sentry.properties", "");

    await runPrettierIfInstalled({ cwd: undefined });

    expect(mocks.spawn).toHaveBeenCalledOnce();
    const args: string[] = mocks.spawn.mock.calls[0]?.[1] ?? [];
    const files = args.slice(args.indexOf("--") + 1);
    expect(files.sort()).toEqual(["App.tsx", "sentry.properties"]);
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it("does not run Prettier when only directories or deleted files changed", async () => {
    unlinkSync("old.js");
    mkdirSync("ios/App.xcworkspace", { recursive: true });
    writeFileSync("ios/App.xcworkspace/contents.xcworkspacedata", "");

    await runPrettierIfInstalled({ cwd: undefined });

    expect(mocks.spawn).not.toHaveBeenCalled();
  });
});
