/**
 * `runPrettierIfInstalled` and `runFormatters` in a real git repository: the
 * paths and arguments they hand to Prettier.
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

import { confirm } from "@clack/prompts";
import { setWizardAnswers } from "../../../../../src/lib/wizard/utils/answers.js";
import {
  runFormatters,
  runPrettierIfInstalled,
} from "../../../../../src/lib/wizard/utils/clack/index.js";

/** The arguments of each formatter call: options before `--`, then files. */
function formatterCalls(): { options: string[]; files: string[] }[] {
  return mocks.spawn.mock.calls.map((call) => {
    const args: string[] = call[1] ?? [];
    const separator = args.indexOf("--");
    return {
      options: args.slice(0, separator),
      files: args.slice(separator + 1).sort(),
    };
  });
}

/**
 * What `git status` reports after `pod install` and a wizard run: a changed
 * file, a deleted file, a new file, and two new untracked directories, one
 * with nothing Prettier formats.
 */
function changeProject(): void {
  writeFileSync("App.tsx", "// changed\n");
  unlinkSync("old.js");
  writeFileSync("sentry.properties", "");
  mkdirSync("ios/App.xcworkspace", { recursive: true });
  writeFileSync("ios/App.xcworkspace/contents.xcworkspacedata", "");
  mkdirSync("app/sentry-example-page", { recursive: true });
  writeFileSync("app/sentry-example-page/page.tsx", "");
}

/** The paths `git status` reports for {@link changeProject}. */
const CHANGED_PATHS = [
  "App.tsx",
  "app/",
  "ios/",
  "old.js",
  "sentry.properties",
];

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
    setWizardAnswers({});
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  // Prettier exits 2 on `ios/` (nothing to format) and on the deleted
  // `old.js` unless told not to; it formats the page inside `app/`.
  it("tells Prettier not to fail on directories or deleted files", async () => {
    changeProject();

    await runPrettierIfInstalled({ cwd: undefined });

    expect(formatterCalls()).toEqual([
      {
        options: [
          "prettier",
          "--ignore-unknown",
          "--no-error-on-unmatched-pattern",
          "--write",
        ],
        files: CHANGED_PATHS,
      },
    ]);
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it("tells Prettier the same in runFormatters, next to Biome", async () => {
    writeFileSync(
      "package.json",
      JSON.stringify({
        devDependencies: { prettier: "2.8.8", "@biomejs/biome": "1.9.4" },
      }),
    );
    changeProject();

    await runFormatters({ cwd: undefined });

    const [prettier, ...biome] = formatterCalls();
    expect(prettier?.options).toContain("--no-error-on-unmatched-pattern");
    expect(prettier?.files).toEqual([...CHANGED_PATHS, "package.json"].sort());
    expect(biome).toHaveLength(2);
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it.each([
    { name: "runPrettierIfInstalled", run: runPrettierIfInstalled },
    { name: "runFormatters", run: runFormatters },
  ])(
    "$name runs Prettier with --run-formatters and not with --no-run-formatters, without asking",
    async ({ run }) => {
      changeProject();

      setWizardAnswers({ "run-formatters": false });
      await run({ cwd: undefined });
      expect(mocks.spawn).not.toHaveBeenCalled();

      setWizardAnswers({ "run-formatters": true });
      await run({ cwd: undefined });
      expect(formatterCalls()).toHaveLength(1);

      expect(confirm).not.toHaveBeenCalled();
    },
  );
});
