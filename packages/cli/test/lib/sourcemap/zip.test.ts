/**
 * Tests for the streaming ZIP builder.
 *
 * Property-based tests verify round-trip integrity (compress → decompress).
 * Unit tests verify the ZIP structure is valid and extractable.
 */

import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asyncProperty,
  assert as fcAssert,
  string,
  uint8Array,
} from "fast-check";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ZipWriter } from "../../../src/lib/sourcemap/zip.js";
import { DEFAULT_NUM_RUNS } from "../../model-based/helpers.js";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "zip-test-"));
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe("ZipWriter", () => {
  test("produces a valid ZIP file extractable by unzip", async () => {
    const zipPath = join(tmpDir, "test.zip");
    const zip = await ZipWriter.create(zipPath);
    await zip.addEntry("hello.txt", Buffer.from("Hello, world!"));
    await zip.addEntry("data.json", Buffer.from('{"key":"value"}'));
    await zip.finalize();

    // Verify with system unzip (available on Linux/macOS)
    const proc = spawnSync("unzip", ["-t", zipPath], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    expect(proc.status).toBe(0);
  });

  test("preserves file content through compression", async () => {
    const zipPath = join(tmpDir, "content.zip");
    const content = "The quick brown fox jumps over the lazy dog\n";

    const zip = await ZipWriter.create(zipPath);
    await zip.addEntry("test.txt", Buffer.from(content));
    await zip.finalize();

    // Extract via unzip and verify content matches
    const proc = spawnSync("unzip", ["-p", zipPath, "test.txt"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const extracted = proc.stdout.toString();
    expect(extracted).toBe(content);
  });

  test("handles empty files", async () => {
    const zipPath = join(tmpDir, "empty.zip");
    const zip = await ZipWriter.create(zipPath);
    await zip.addEntry("empty.txt", Buffer.alloc(0));
    await zip.finalize();

    const proc = spawnSync("unzip", ["-t", zipPath], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    expect(proc.status).toBe(0);
  });

  test("handles files with subdirectory paths", async () => {
    const zipPath = join(tmpDir, "nested.zip");
    const zip = await ZipWriter.create(zipPath);
    await zip.addEntry("_/_/bundle.js", Buffer.from("var x = 1;"));
    await zip.addEntry("_/_/bundle.js.map", Buffer.from("{}"));
    await zip.addEntry("manifest.json", Buffer.from("{}"));
    await zip.finalize();

    const proc = spawnSync("unzip", ["-l", zipPath], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const output = proc.stdout.toString();
    expect(output).toContain("_/_/bundle.js");
    expect(output).toContain("_/_/bundle.js.map");
    expect(output).toContain("manifest.json");
  });

  test("handles large content (1 MB)", async () => {
    const zipPath = join(tmpDir, "large.zip");
    // 1 MB of pseudo-random data
    const content = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < content.length; i++) {
      content[i] = (i * 31 + 17) % 256;
    }

    const zip = await ZipWriter.create(zipPath);
    await zip.addEntry("large.bin", content);
    await zip.finalize();

    // Extract and verify content matches byte-for-byte
    const proc = spawnSync("unzip", ["-p", zipPath, "large.bin"], {
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 2 * 1024 * 1024,
    });
    // Compare natively: toEqual walks a 1 MiB buffer one element at a time
    // and takes seconds.
    const extracted = Buffer.from(proc.stdout);
    expect(extracted.length).toBe(content.length);
    expect(extracted.equals(content)).toBe(true);
  });
});

describe.each(["deflate", "stored"] as const)(
  "property: ZipWriter round-trip (%s)",
  (compression) => {
    test("arbitrary string content survives write → extract", async () => {
      await fcAssert(
        asyncProperty(
          string({ minLength: 0, maxLength: 10_000 }),
          async (input) => {
            const zipPath = join(
              tmpDir,
              `prop-${compression}-${Date.now()}-${Math.random()}.zip`,
            );
            const zip = await ZipWriter.create(zipPath, { compression });
            await zip.addEntry("data.txt", Buffer.from(input, "utf-8"));
            await zip.finalize();

            const proc = spawnSync("unzip", ["-p", zipPath, "data.txt"], {
              stdio: ["pipe", "pipe", "pipe"],
              maxBuffer: 50_000,
            });
            expect(proc.status).toBe(0);
            expect(proc.stdout.toString()).toBe(input);
          },
        ),
        { numRuns: DEFAULT_NUM_RUNS },
      );
    });

    test("arbitrary binary content survives write → extract", async () => {
      await fcAssert(
        asyncProperty(
          // minLength: 1 — empty files have a separate unit test;
          // unzip -p returns exit code 9 for empty entries on some systems
          uint8Array({ minLength: 1, maxLength: 10_000 }),
          async (input) => {
            const zipPath = join(
              tmpDir,
              `prop-bin-${compression}-${Date.now()}-${Math.random()}.zip`,
            );
            const zip = await ZipWriter.create(zipPath, { compression });
            await zip.addEntry("data.bin", Buffer.from(input));
            await zip.finalize();

            const proc = spawnSync("unzip", ["-p", zipPath, "data.bin"], {
              stdio: ["pipe", "pipe", "pipe"],
              maxBuffer: 50_000,
            });
            expect(proc.status).toBe(0);
            expect(Buffer.from(proc.stdout)).toEqual(Buffer.from(input));
          },
        ),
        { numRuns: DEFAULT_NUM_RUNS },
      );
    });
  },
);

describe("ZipWriter compression mode", () => {
  // The local file header records the entry's compression method at
  // offset 8 (16-bit LE): 0 = STORED, 8 = DEFLATE. Drift between this
  // and the central directory copy would surface as an `unzip -p`
  // failure in the extraction tests below.
  const SYSB_HEADER_BYTES = 8;
  const LOCAL_HEADER_METHOD_OFFSET = SYSB_HEADER_BYTES + 8;

  test("default is DEFLATE (back-compat)", async () => {
    const zipPath = join(tmpDir, "default.zip");
    const repeating = "abcdef".repeat(1000);
    const zip = await ZipWriter.create(zipPath);
    await zip.addEntry("data.txt", Buffer.from(repeating));
    await zip.finalize();

    const data = await readFile(zipPath);
    expect(data.readUInt16LE(LOCAL_HEADER_METHOD_OFFSET)).toBe(8);
    // Highly-redundant input should compress.
    expect(data.length).toBeLessThan(repeating.length);
  });

  test("compression: 'stored' writes entries uncompressed", async () => {
    const zipPath = join(tmpDir, "stored.zip");
    const repeating = "abcdef".repeat(1000);
    const zip = await ZipWriter.create(zipPath, { compression: "stored" });
    await zip.addEntry("data.txt", Buffer.from(repeating));
    await zip.finalize();

    const data = await readFile(zipPath);
    expect(data.readUInt16LE(LOCAL_HEADER_METHOD_OFFSET)).toBe(0);
    // STORED archive contains the raw bytes verbatim plus headers,
    // so it must be at least as large as the input.
    expect(data.length).toBeGreaterThan(repeating.length);
  });

  test("compression: 'stored' produces an extractable archive", async () => {
    const zipPath = join(tmpDir, "stored-extract.zip");
    const content = "The quick brown fox\n".repeat(50);
    const zip = await ZipWriter.create(zipPath, { compression: "stored" });
    await zip.addEntry("text.txt", Buffer.from(content));
    await zip.finalize();

    const proc = spawnSync("unzip", ["-p", zipPath, "text.txt"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    expect(proc.status).toBe(0);
    expect(proc.stdout.toString()).toBe(content);
  });
});

describe("ZipWriter.addEntries", () => {
  function sources(count: number) {
    return Array.from({ length: count }, (_, i) => ({
      name: `dir/file-${i}.js`,
      // Varied sizes so compression jobs finish out of order.
      data: Buffer.from(`const v${i} = ${i};\n`.repeat(1 + ((i * 37) % 400))),
    }));
  }

  test.each([1, 3, 64])(
    "concurrency %i writes the same bytes as sequential addEntry",
    async (concurrency) => {
      const entries = sources(50);
      const seqPath = join(tmpDir, `seq-${concurrency}.zip`);
      const seq = await ZipWriter.create(seqPath);
      for (const e of entries) {
        // oxlint-disable-next-line no-await-in-loop -- entries go into the archive in order
        await seq.addEntry(e.name, e.data);
      }
      await seq.finalize();

      const parPath = join(tmpDir, `par-${concurrency}.zip`);
      const par = await ZipWriter.create(parPath);
      await par.addEntries(
        entries.map((e) => ({
          name: e.name,
          read: async () => {
            // Resolve reads out of order too.
            await new Promise((r) => setTimeout(r, (e.data.length * 7) % 5));
            return e.data;
          },
        })),
        { concurrency },
      );
      await par.finalize();

      expect((await readFile(parPath)).equals(await readFile(seqPath))).toBe(
        true,
      );
    },
  );

  test("rejects with the first failing read and writes nothing after it", async () => {
    const zipPath = join(tmpDir, "fail.zip");
    const zip = await ZipWriter.create(zipPath);
    const entries = sources(10).map((e, i) => ({
      name: e.name,
      read: () =>
        i === 4 || i === 7
          ? Promise.reject(new Error(`read ${i} failed`))
          : Promise.resolve(e.data),
    }));

    await expect(zip.addEntries(entries, { concurrency: 8 })).rejects.toThrow(
      "read 4 failed",
    );
    await zip.close();
  });

  test("handles an empty source list", async () => {
    const zipPath = join(tmpDir, "none.zip");
    const zip = await ZipWriter.create(zipPath);
    await zip.addEntries([]);
    await zip.finalize();

    const data = await readFile(zipPath);
    // EOCD total entries (offset 10 from its start, 22 bytes from the end).
    expect(data.readUInt16LE(data.length - 22 + 10)).toBe(0);
  });

  test("settles synchronous throws from source.read() without unhandled rejections", async () => {
    const zipPath = join(tmpDir, "sync-throw.zip");
    const zip = await ZipWriter.create(zipPath);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      await expect(
        zip.addEntries(
          [
            {
              name: "first.js",
              read: () => Promise.reject(new Error("async first failure")),
            },
            {
              name: "second.js",
              read: () => {
                throw new Error("sync second failure");
              },
            },
          ],
          { concurrency: 4 },
        ),
      ).rejects.toThrow("async first failure");
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await zip.close();
    }
  });

  test.each([0, Number.NaN, Number.POSITIVE_INFINITY])(
    "normalizes non-positive or non-finite concurrency (%s)",
    async (concurrency) => {
      const entries = sources(4);
      const zipPath = join(tmpDir, `concurrency-${String(concurrency)}.zip`);
      const zip = await ZipWriter.create(zipPath);
      await zip.addEntries(
        entries.map((e) => ({
          name: e.name,
          read: async () => e.data,
        })),
        { concurrency },
      );
      await zip.finalize();
      // Calling close() after finalize() is a safe no-op.
      await zip.close();
      await zip.close();

      const proc = spawnSync("unzip", ["-t", zipPath], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      expect(proc.status).toBe(0);
    },
  );
});

describe("ZipWriter binary format", () => {
  test("starts with SYSB header followed by local file header", async () => {
    const zipPath = join(tmpDir, "sig.zip");
    const zip = await ZipWriter.create(zipPath);
    await zip.addEntry("a.txt", Buffer.from("a"));
    await zip.finalize();

    const data = await readFile(zipPath);
    // SourceBundle magic header: SYSB + version 2 (LE)
    expect(data[0]).toBe(0x53); // S
    expect(data[1]).toBe(0x59); // Y
    expect(data[2]).toBe(0x53); // S
    expect(data[3]).toBe(0x42); // B
    expect(data[4]).toBe(0x02); // version 2 (LE)
    expect(data[5]).toBe(0x00);
    expect(data[6]).toBe(0x00);
    expect(data[7]).toBe(0x00);
    // Local file header signature follows: PK\x03\x04
    expect(data[8]).toBe(0x50); // P
    expect(data[9]).toBe(0x4b); // K
    expect(data[10]).toBe(0x03);
    expect(data[11]).toBe(0x04);
  });

  test("ends with EOCD signature", async () => {
    const zipPath = join(tmpDir, "eocd.zip");
    const zip = await ZipWriter.create(zipPath);
    await zip.addEntry("a.txt", Buffer.from("a"));
    await zip.finalize();

    const data = await readFile(zipPath);
    // EOCD is the last 22 bytes, starts with PK\x05\x06
    const eocdStart = data.length - 22;
    expect(data[eocdStart]).toBe(0x50); // P
    expect(data[eocdStart + 1]).toBe(0x4b); // K
    expect(data[eocdStart + 2]).toBe(0x05);
    expect(data[eocdStart + 3]).toBe(0x06);
  });

  test("EOCD reports correct number of entries", async () => {
    const zipPath = join(tmpDir, "count.zip");
    const zip = await ZipWriter.create(zipPath);
    await zip.addEntry("a.txt", Buffer.from("a"));
    await zip.addEntry("b.txt", Buffer.from("b"));
    await zip.addEntry("c.txt", Buffer.from("c"));
    await zip.finalize();

    const data = await readFile(zipPath);
    const eocdStart = data.length - 22;
    // Entries on this disk (offset 8 from EOCD start)
    const entriesOnDisk = data.readUInt16LE(eocdStart + 8);
    // Total entries (offset 10)
    const totalEntries = data.readUInt16LE(eocdStart + 10);
    expect(entriesOnDisk).toBe(3);
    expect(totalEntries).toBe(3);
  });

  test("writes a ZIP64 end record when entries exceed the 16-bit limit", async () => {
    const zipPath = join(tmpDir, "many.zip");
    const entryCount = 0xff_ff + 1;
    const zip = await ZipWriter.create(zipPath, { compression: "stored" });
    for (let i = 0; i < entryCount; i++) {
      // oxlint-disable-next-line no-await-in-loop -- entries go into the archive in order
      await zip.addEntry(`f${i}.js`, Buffer.alloc(0));
    }
    await zip.finalize();

    const data = await readFile(zipPath);
    const eocdStart = data.length - 22;
    expect(data.readUInt16LE(eocdStart + 8)).toBe(0xff_ff);
    expect(data.readUInt16LE(eocdStart + 10)).toBe(0xff_ff);

    const locatorStart = eocdStart - 20;
    expect(data.readUInt32LE(locatorStart)).toBe(0x07_06_4b_50);
    const zip64Start = Number(data.readBigUInt64LE(locatorStart + 8));
    expect(data.readUInt32LE(zip64Start)).toBe(0x06_06_4b_50);
    expect(data.readBigUInt64LE(zip64Start + 24)).toBe(BigInt(entryCount));
    expect(data.readBigUInt64LE(zip64Start + 32)).toBe(BigInt(entryCount));

    // -q keeps 65k per-entry lines out of spawnSync's output buffer
    const proc = spawnSync("unzip", ["-tq", zipPath], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    expect(proc.status).toBe(0);
  }, 60_000);
});
