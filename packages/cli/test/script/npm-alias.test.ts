import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { packNpmAlias } from "../../script/lib/npm-alias.js";

/** Prints the name that it runs as, the way `bin.ts` reads it. */
const BIN = `#!/usr/bin/env node
console.log(require("node:path").basename(process.argv[1]));
`;

describe("packNpmAlias", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sentry-npm-alias-test-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Pack a minimal `sentry` package and return its tarball path. */
  function packSentry(): string {
    const source = join(dir, "sentry");
    mkdirSync(join(source, "dist"), { recursive: true });
    writeFileSync(
      join(source, "package.json"),
      JSON.stringify({
        name: "sentry",
        version: "4.0.0",
        bin: { sentry: "./dist/bin.cjs" },
        files: ["dist/*.cjs", "README.md"],
        // Must not run: the alias is packed with --ignore-scripts.
        scripts: { prepack: "exit 1" },
      }),
    );
    writeFileSync(join(source, "dist", "bin.cjs"), BIN);
    writeFileSync(join(source, "README.md"), "# sentry\n");
    execFileSync(
      "npm",
      ["pack", "--ignore-scripts", "--pack-destination", dir],
      { cwd: source, stdio: "ignore" },
    );
    return join(dir, "sentry-4.0.0.tgz");
  }

  test("renames the package and swaps the README", async () => {
    const readme = join(dir, "alias-README.md");
    writeFileSync(readme, "# @sentry/cli\n");
    const out = join(dir, "out");
    mkdirSync(out);

    await packNpmAlias(packSentry(), readme, out);

    expect(readdirSync(out)).toEqual(["sentry-cli-4.0.0.tgz"]);
    const extracted = join(dir, "extracted");
    mkdirSync(extracted);
    execFileSync("tar", [
      "-xzf",
      join(out, "sentry-cli-4.0.0.tgz"),
      "-C",
      extracted,
    ]);
    const manifest = JSON.parse(
      readFileSync(join(extracted, "package", "package.json"), "utf-8"),
    );
    expect(manifest).toMatchObject({
      name: "@sentry/cli",
      version: "4.0.0",
      bin: { sentry: "./dist/bin.cjs", "sentry-cli": "./dist/bin.cjs" },
      publishConfig: { access: "public" },
    });
    expect(readFileSync(join(extracted, "package", "README.md"), "utf-8")).toBe(
      "# @sentry/cli\n",
    );
    expect(
      readFileSync(join(extracted, "package", "dist", "bin.cjs"), "utf-8"),
    ).toBe(BIN);
  });

  // Both bins name one file, so npx still runs `sentry` for a bare
  // `npx @sentry/cli`. With two files it fails: "could not determine
  // executable to run".
  test("npx runs sentry by default and sentry-cli on request", async () => {
    const readme = join(dir, "alias-README.md");
    writeFileSync(readme, "# @sentry/cli\n");
    await packNpmAlias(packSentry(), readme, dir);
    const spec = `file:${join(dir, "sentry-cli-4.0.0.tgz")}`;
    const npx = (args: string[]) =>
      execFileSync("npx", ["--yes", ...args], {
        cwd: dir,
        encoding: "utf-8",
        env: {
          ...process.env,
          npm_config_cache: join(dir, "npm-cache"),
          npm_config_update_notifier: "false",
        },
      }).trim();

    expect(npx([spec])).toBe("sentry");
    expect(npx(["--package", spec, "sentry-cli"])).toBe("sentry-cli");
  });
});
