/**
 * Tests for the shared download output helpers: safe file names,
 * `Content-Disposition` names, no-clobber writes and `--output -`.
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  contentDispositionFileName,
  downloadToStdout,
  safeFileName,
  writeDownloadFile,
} from "../../src/lib/download-output.js";
import { ValidationError } from "../../src/lib/errors.js";

describe("safeFileName", () => {
  test.each([
    ["crash.dmp", "crash.dmp"],
    ["../../.bashrc", "bashrc"],
    [".npmrc", "npmrc"],
    ["C:\\Users\\me\\screenshot.png", "screenshot.png"],
    ["bad\nname\u0007.txt", "badname.txt"],
    ['a<b>c:"d|e?f*.txt', "a_b_c__d_e_f_.txt"],
    ["  spaced   out .log ", "spaced out .log"],
    ["..", undefined],
    ["/", undefined],
    ["", undefined],
    [null, undefined],
  ])("%j → %j", (name, expected) => {
    expect(safeFileName(name)).toBe(expected);
  });

  test("keeps long names under the filesystem limit", () => {
    expect(safeFileName(`${"a".repeat(300)}.txt`)?.length).toBe(200);
  });
});

describe("contentDispositionFileName", () => {
  test.each([
    ['attachment; filename="app@1.2+3.ipa"', "app@1.2+3.ipa"],
    ["attachment; filename=plain.bin", "plain.bin"],
    [
      "attachment; filename=\"fallback.txt\"; filename*=UTF-8''r%C3%A9sum%C3%A9.txt",
      "résumé.txt",
    ],
    ['attachment; filename="../../etc/passwd"', "passwd"],
    ['attachment; filename="say \\"hi\\".txt"', "say _hi_.txt"],
    ["attachment", undefined],
    [null, undefined],
  ])("%j → %j", (header, expected) => {
    expect(contentDispositionFileName(header)).toBe(expected);
  });
});

describe("writeDownloadFile", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "download-output-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("streams the body to a new file, creating its directory", async () => {
    const path = join(dir, "nested", "out.bin");

    await writeDownloadFile(path, Readable.from(["a", "b"]), false);

    expect(await readFile(path, "utf8")).toBe("ab");
  });

  test("refuses an existing file without force, before starting the body", async () => {
    const path = join(dir, "out.bin");
    await writeFile(path, "MINE");
    let started = false;

    const error = await writeDownloadFile(
      path,
      async () => {
        started = true;
        return "NEW";
      },
      false,
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ValidationError);
    expect(String(error)).toContain("Pass --force to replace it");
    expect(started).toBe(false);
    expect(await readFile(path, "utf8")).toBe("MINE");
  });

  test("replaces an existing file with force", async () => {
    const path = join(dir, "out.bin");
    await writeFile(path, "MINE");

    await writeDownloadFile(path, "NEW", true);

    expect(await readFile(path, "utf8")).toBe("NEW");
  });

  test("removes the partial file when the body fails", async () => {
    const path = join(dir, "out.bin");
    async function* failing() {
      yield new TextEncoder().encode("part");
      throw new Error("connection reset");
    }

    await expect(writeDownloadFile(path, failing(), false)).rejects.toThrow(
      "connection reset",
    );
    await expect(readFile(path)).rejects.toThrow();
  });
});

describe("downloadToStdout", () => {
  test("yields each chunk as raw bytes", async () => {
    const chunks: Uint8Array[] = [];
    for await (const output of downloadToStdout(
      Readable.from([Buffer.from("ab"), Buffer.from("c")]),
    )) {
      chunks.push(output.data);
    }

    expect(Buffer.concat(chunks).toString()).toBe("abc");
  });

  test("encodes a string body", async () => {
    const [output] = await Array.fromAsync(downloadToStdout('{"a":1}'));

    expect(output?.data).toEqual(new TextEncoder().encode('{"a":1}'));
  });
});
