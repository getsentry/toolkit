/**
 * Tests that the `xcode` package works in strict mode.
 *
 * The built CLI is CommonJS chunks that start with `"use strict"`, so every
 * bundled dependency runs in strict mode. `xcode` 3.0.1 assigns to variables
 * it never declares, which throws there; `patches/xcode@3.0.1.patch` declares
 * them. Running from source loads `xcode` as its own sloppy-mode module, so
 * only a bundle shows the problem.
 */

import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, describe, expect, test } from "vitest";
import { umdRequirePlugin } from "../../script/lib/umd-require-plugin.js";

const require = createRequire(import.meta.url);
const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "../..");
const FIXTURE = join(
  CLI_DIR,
  "test/fixtures/wizard/apple/xcode-15-compatible-project/Project.xcodeproj/project.pbxproj",
);

const outDir = mkdtempSync(join(tmpdir(), "xcode-strict-"));
afterAll(() => rmSync(outDir, { recursive: true, force: true }));

type XcodeProject = {
  parseSync(): void;
  generateUuid(): string;
  getFirstTarget(): { uuid: string };
  addBuildPhase(
    files: string[],
    type: string,
    comment: string,
    target: string,
    options: { shellPath: string; shellScript: string },
  ): { uuid: string };
  writeSync(): string;
};

/** Bundle `xcode` as a strict-mode CommonJS file, as the CLI build does, and load it. */
async function loadStrictXcode(): Promise<{
  project(path: string): XcodeProject;
}> {
  const result = await build({
    stdin: {
      contents: 'module.exports = require("xcode");',
      resolveDir: CLI_DIR,
      loader: "js",
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    banner: { js: '"use strict";' },
    logLevel: "silent",
    plugins: [umdRequirePlugin],
  });
  const file = join(outDir, "xcode.cjs");
  writeFileSync(file, result.outputFiles[0]?.text ?? "");
  return require(file);
}

describe("xcode in strict mode", () => {
  test("adds a shell script build phase", async () => {
    const xcode = await loadStrictXcode();
    const pbxproj = join(outDir, "project.pbxproj");
    cpSync(FIXTURE, pbxproj);
    const project = xcode.project(pbxproj);
    project.parseSync();

    expect(project.generateUuid()).toMatch(/^[0-9A-F]{24}$/);
    const phase = project.addBuildPhase(
      [],
      "PBXShellScriptBuildPhase",
      "Upload Debug Symbols to Sentry",
      project.getFirstTarget().uuid,
      { shellPath: "/bin/sh", shellScript: "echo sentry" },
    );

    expect(phase.uuid).toMatch(/^[0-9A-F]{24}$/);
    expect(project.writeSync()).toContain("Upload Debug Symbols to Sentry");
  });
});
