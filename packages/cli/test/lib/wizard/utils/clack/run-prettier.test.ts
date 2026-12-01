/**
 * `runPrettierIfInstalled` and `runFormatters` in a real git repository:
 * which paths they hand to the formatters.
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

import {
  runFormatters,
  runPrettierIfInstalled,
} from "../../../../../src/lib/wizard/utils/clack/index.js";

/** The file arguments of each formatter call, after `--`. */
function formatterFiles(): string[][] {
  return mocks.spawn.mock.calls.map((call) => {
    const args: string[] = call[1] ?? [];
    return args.slice(args.indexOf("--") + 1).sort();
  });
}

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

  it("passes changed files and the files in new directories, but not directories or deleted files", async () => {
    writeFileSync("App.tsx", "// changed\n");
    unlinkSync("old.js");
    mkdirSync("ios/App.xcworkspace", { recursive: true });
    writeFileSync("ios/App.xcworkspace/contents.xcworkspacedata", "");
    mkdirSync("app/sentry-example-page", { recursive: true });
    writeFileSync("app/sentry-example-page/page.tsx", "");
    writeFileSync("sentry.properties", "");

    await runPrettierIfInstalled({ cwd: undefined });

    expect(formatterFiles()).toEqual([
      [
        "App.tsx",
        "app/sentry-example-page/page.tsx",
        "ios/App.xcworkspace/contents.xcworkspacedata",
        "sentry.properties",
      ],
    ]);
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it("does not run Prettier when only deleted files or empty directories changed", async () => {
    unlinkSync("old.js");
    mkdirSync("ios/App.xcworkspace", { recursive: true });

    await runPrettierIfInstalled({ cwd: undefined });

    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it("passes only files to every formatter in runFormatters", async () => {
    writeFileSync(
      "package.json",
      JSON.stringify({
        devDependencies: { prettier: "2.8.8", "@biomejs/biome": "1.9.4" },
      }),
    );
    unlinkSync("old.js");
    mkdirSync("app/sentry-example-page", { recursive: true });
    writeFileSync("app/sentry-example-page/page.tsx", "");

    await runFormatters({ cwd: undefined });

    // Prettier, then Biome's format and check
    const files = ["app/sentry-example-page/page.tsx", "package.json"];
    expect(formatterFiles()).toEqual([files, files, files]);
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it("skips the formatters in a subdirectory of the repository", async () => {
    // `git status` paths are relative to the repository root, so none
    // resolves from a monorepo package's directory.
    mkdirSync("apps/mobile", { recursive: true });
    writeFileSync(
      "apps/mobile/package.json",
      JSON.stringify({ devDependencies: { prettier: "2.8.8" } }),
    );
    writeFileSync("apps/mobile/App.tsx", "");
    process.chdir("apps/mobile");

    await runPrettierIfInstalled({ cwd: undefined });

    expect(mocks.spawn).not.toHaveBeenCalled();
  });
});
