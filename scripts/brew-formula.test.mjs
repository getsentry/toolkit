import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

// The `sentry` Homebrew formula's `install`, from the template in `.craft.yml`,
// run by Ruby with stand-ins for the Homebrew API it uses.

const craftConfig = readFileSync(
  new URL("../.craft.yml", import.meta.url),
  "utf8",
);

/** The `sentry` brew target's template, with placeholders filled in. */
function formulaSource() {
  const block =
    /formula: sentry\n(?:.*\n)*?\s+template: \|\n((?:(?: {10}.*)?\n)+)/.exec(
      craftConfig,
    )?.[1];
  assert.ok(block, "no `template: |` under `formula: sentry` in .craft.yml");
  return block
    .split("\n")
    .map((line) => line.slice(10))
    .join("\n")
    .replaceAll(/\{\{[^}]+\}\}/g, "0");
}

const harness = fileURLToPath(
  new URL("brew-formula-harness.rb", import.meta.url),
);

const hasRuby = spawnSync("ruby", ["--version"]).status === 0;
const directory = mkdtempSync(join(tmpdir(), "brew-formula-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const formulaPath = join(directory, "sentry.rb");
writeFileSync(formulaPath, formulaSource());

let caseCount = 0;

/**
 * Install the formula into a fresh prefix and say whether it added the
 * `sentry-cli` shim. `setup` gets the prefix and a PATH directory outside it.
 */
function install(setup = () => {}) {
  const prefix = join(directory, `prefix-${caseCount++}`);
  const userBin = join(prefix, "user-bin");
  mkdirSync(join(prefix, "bin"), { recursive: true });
  mkdirSync(join(prefix, "Cellar"));
  mkdirSync(userBin);
  setup(prefix, userBin);
  const result = spawnSync("ruby", [harness], {
    encoding: "utf8",
    env: {
      ...process.env,
      FORMULA: formulaPath,
      PREFIX: prefix,
      KEG: join(prefix, "Cellar/sentry/4.0.0"),
      USER_PATH: [join(prefix, "bin"), userBin].join(":"),
    },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

/** A file at `path`, and a symlink to it at `link`. */
function linkTo(path, link) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
  symlinkSync(path, link);
}

// Ruby comes with macOS and GitHub's Ubuntu runners; CI must not skip these.
describe(
  "sentry formula install",
  { skip: !(hasRuby || process.env.CI) && "needs ruby" },
  () => {
    test("adds a sentry-cli shim", () => {
      assert.equal(install(), "shim");
    });

    test("keeps the shim of an earlier version", () => {
      const output = install((prefix) =>
        linkTo(
          join(prefix, "Cellar/sentry/3.9.0/bin/sentry"),
          join(prefix, "bin/sentry-cli"),
        ),
      );
      assert.equal(output, "shim");
    });

    test("replaces a broken sentry-cli link", () => {
      const output = install((prefix) =>
        symlinkSync(join(prefix, "missing"), join(prefix, "bin/sentry-cli")),
      );
      assert.equal(output, "shim");
    });

    test("leaves a linked sentry-cli@3 alone", () => {
      const output = install((prefix) =>
        linkTo(
          join(prefix, "Cellar/sentry-cli@3/3.8.3/bin/sentry-cli"),
          join(prefix, "bin/sentry-cli"),
        ),
      );
      assert.equal(output, "no shim");
    });

    test("does not shadow a sentry-cli elsewhere on PATH", () => {
      const output = install((_prefix, userBin) =>
        writeFileSync(join(userBin, "sentry-cli"), "", { mode: 0o755 }),
      );
      assert.equal(output, "no shim");
    });
  },
);
