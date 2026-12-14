import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { findTarballs } from "./validate-npm-runtime.mjs";

const root = mkdtempSync(join(tmpdir(), "validate-npm-runtime-"));
after(() => rmSync(root, { recursive: true, force: true }));

/** A package folder with the given files, each holding `bytes` bytes. */
function packageDir(name, files, bytes = 1) {
  const directory = join(root, name);
  for (const file of files) {
    const path = join(directory, file);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "x".repeat(bytes));
  }
  return directory;
}

describe("findTarballs", () => {
  test("returns the package, then its optional tarballs", () => {
    const directory = packageDir("with-optional", [
      "package.tgz",
      "optional/sentry-cli-sqlite-wasm-0.8.59.tgz",
      "optional/README.md",
    ]);
    assert.deepEqual(findTarballs(directory), [
      join(directory, "package.tgz"),
      join(directory, "optional/sentry-cli-sqlite-wasm-0.8.59.tgz"),
    ]);
  });

  test("returns only the package without an optional folder", () => {
    const directory = packageDir("alone", ["sentry-4.7.0.tgz"]);
    assert.deepEqual(findTarballs(directory), [
      join(directory, "sentry-4.7.0.tgz"),
    ]);
  });

  test("rejects a folder without exactly one package", () => {
    assert.throws(
      () => findTarballs(packageDir("two", ["a.tgz", "b.tgz"])),
      /Expected one \.tgz .*, found 2/,
    );
    assert.throws(
      () => findTarballs(packageDir("none", ["optional/a.tgz"])),
      /found 0/,
    );
  });

  test("rejects an empty package", () => {
    assert.throws(
      () => findTarballs(packageDir("empty", ["package.tgz"], 0)),
      /is 0 bytes/,
    );
  });
});
