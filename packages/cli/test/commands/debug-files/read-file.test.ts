/**
 * Tests for the shared source-file reader of the `debug-files` commands.
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { readSourceFile } from "../../../src/commands/debug-files/read-file.js";

describe("readSourceFile", () => {
  test("returns the contents of a source file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-source-"));
    const path = join(dir, "main.c");
    await writeFile(path, "int main;");

    expect(Buffer.from(readSourceFile(path) ?? []).toString()).toBe(
      "int main;",
    );
  });

  test("skips a missing source and one that can't be read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-source-"));

    expect(readSourceFile(join(dir, "missing.c"))).toBeNull();
    expect(readSourceFile(dir)).toBeNull();
  });
});
