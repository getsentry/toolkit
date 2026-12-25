/**
 * Tests for reading debug file metadata without loading the file.
 *
 * The probe must report what symbolic reports for the same file, so each
 * fixture is checked against a full parse. The fixtures come from symbolic's
 * own test files (see test/fixtures/dif/probe/README.md), plus the ELF library
 * the symbolication tests use.
 */

import {
  copyFile,
  mkdtemp,
  open,
  readFile,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { listSources, parseDebugFile } from "../../../src/lib/dif/index.js";
import {
  cleanPath,
  listPdbSourcePaths,
  probeDebugFile,
} from "../../../src/lib/dif/probe.js";
import {
  buildDifFilters,
  prepareDifs,
  scanPaths,
} from "../../../src/lib/dif/scan.js";

function fixture(path: string): string {
  return fileURLToPath(new URL(`../../fixtures/${path}`, import.meta.url));
}

const FIXTURES = [
  ["dif/probe/CrashWithException.pdb", "pdb"],
  ["dif/probe/arm32_debuginfo", "elf"],
  ["dif/probe/arm32_executable", "elf"],
  ["dif/probe/cfi_test", "elf"],
  ["dif/probe/dynsyms_only", "elf"],
  ["dif/probe/elf_compressed_gnu", "elf"],
  ["dif/probe/elf_compressed_shf", "elf"],
  ["dif/probe/variables", "elf"],
  ["symbolication/libcrash.so", "elf"],
] as const;

describe("probeDebugFile", () => {
  test.each(FIXTURES)("matches a full parse of %s", async (path, format) => {
    const parsed = parseDebugFile(
      new Uint8Array(await readFile(fixture(path))),
    );
    expect(parsed.objects).toHaveLength(1);
    expect(await probeDebugFile(fixture(path), format)).toEqual(
      parsed.objects[0],
    );
  });

  test("returns null for a truncated file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dif-probe-"));
    try {
      for (const [path, format] of FIXTURES) {
        const copy = join(dir, "truncated");
        // oxlint-disable-next-line no-await-in-loop -- one copy at a time
        await copyFile(fixture(path), copy);
        // oxlint-disable-next-line no-await-in-loop -- one copy at a time
        await truncate(copy, 40);
        // oxlint-disable-next-line no-await-in-loop -- one copy at a time
        expect(await probeDebugFile(copy, format)).toBeNull();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("gives up on metadata that claims more than 64 MiB", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dif-probe-"));
    try {
      // Point libcrash.so's section name table at 100 MiB of a sparse tail.
      const copy = join(dir, "libhostile.so");
      await copyFile(fixture("symbolication/libcrash.so"), copy);
      await truncate(copy, 200 * 1024 * 1024);
      const fh = await open(copy, "r+");
      try {
        const header = Buffer.alloc(64);
        await fh.read(header, 0, 64, 0);
        const shoff = Number(header.readBigUInt64LE(40));
        const shstrndx = header.readUInt16LE(62);
        const size = Buffer.alloc(8);
        size.writeBigUInt64LE(BigInt(100 * 1024 * 1024));
        await fh.write(size, 0, 8, shoff + shstrndx * 64 + 32);
      } finally {
        await fh.close();
      }
      expect(await probeDebugFile(copy, "elf")).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("gives up on a PDB stream table that claims more than 64 MiB", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dif-probe-"));
    try {
      // 1 MiB pages and a 1 GiB stream table, spread over 1024 sparse pages.
      const pageSize = 1024 * 1024;
      const tablePages = 1024;
      const copy = join(dir, "hostile.pdb");
      const header = Buffer.alloc(4096);
      header.write("Microsoft C/C++ MSF 7.00\r\n\x1aDS\0\0\0", "latin1");
      header.writeUInt32LE(pageSize, 32);
      header.writeUInt32LE(tablePages + 2, 40);
      header.writeUInt32LE(tablePages * pageSize, 44);
      header.writeUInt32LE(1, 52);
      const list = Buffer.alloc(tablePages * 4);
      for (let i = 0; i < tablePages; i++) {
        list.writeUInt32LE(i + 2, i * 4);
      }
      await writeFile(copy, header);
      const fh = await open(copy, "r+");
      try {
        await fh.write(list, 0, list.length, pageSize);
      } finally {
        await fh.close();
      }
      await truncate(copy, (tablePages + 2) * pageSize);

      const before = process.memoryUsage().arrayBuffers;
      expect(await probeDebugFile(copy, "pdb")).toBeNull();
      expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(
        64 * 1024 * 1024,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("listPdbSourcePaths", () => {
  const PDB = fixture("dif/probe/CrashWithException.pdb");
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "dif-sources-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("lists the same paths as a full parse", async () => {
    const [object] = listSources(new Uint8Array(await readFile(PDB))).objects;
    const expected = new Set(object?.files.map((file) => file.path));
    expect(expected.size).toBeGreaterThan(0);

    const paths = await listPdbSourcePaths(PDB);
    expect(paths?.toSorted()).toEqual([...expected].toSorted());
  });

  test("returns null when a name offset is corrupt", async () => {
    const bytes = await readFile(PDB);
    const paths = await listPdbSourcePaths(PDB);
    // Clear the NUL before one of the names, so its offset points mid-name.
    // Every occurrence is patched, since other streams hold the names too.
    const name = Buffer.from(`\0${paths?.[1]}\0`);
    for (let at = bytes.indexOf(name); at >= 0; at = bytes.indexOf(name, at)) {
      bytes[at] = 0x78;
    }
    const copy = join(dir, "corrupt.pdb");
    await writeFile(copy, bytes);
    expect(await listPdbSourcePaths(copy)).toBeNull();
  });

  test("returns null for a truncated file", async () => {
    const copy = join(dir, "truncated.pdb");
    await writeFile(copy, (await readFile(PDB)).subarray(0, 8192));
    expect(await listPdbSourcePaths(copy)).toBeNull();
  });
});

// The expected values are what symbolic's `clean_path` returns.
test.each([
  ["C:\\src\\.\\a\\..\\main.cpp", "C:\\src\\main.cpp"],
  ["C:/src/main.cpp", "C:\\src\\main.cpp"],
  ["c:\\src/include\\a.h", "c:\\src\\include\\a.h"],
  ["\\\\server\\share\\a.h", "\\\\server\\share\\a.h"],
  ["/a/b/../c", "/a/c"],
  ["/a/../b", "b"],
  ["/foo/../../b", "../b"],
  ["../a/../b", "../a/../b"],
  ["./a.c", "a.c"],
  ["a.c", "a.c"],
])("cleanPath(%j) is %j", (path, expected) => {
  expect(cleanPath(path)).toBe(expected);
});

describe("prepareDifs with files over 2 GiB", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "dif-probe-large-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  // Padding a fixture with a sparse tail past 2 GiB leaves its metadata
  // readable, but makes the file too large for fs.readFile and symbolic.
  test.each([
    ["dif/probe/CrashWithException.pdb", "huge.pdb"],
    ["symbolication/libcrash.so", "libhuge.so"],
  ])(
    "reads the metadata of %s padded past 2 GiB",
    async (path, name) => {
      const expected = parseDebugFile(
        new Uint8Array(await readFile(fixture(path))),
      ).objects[0];
      const copy = join(dir, name);
      await copyFile(fixture(path), copy);
      await truncate(copy, 2 ** 31 + 4096);

      const { prepared, oversizedCount } = await prepareDifs(
        await scanPaths([copy]),
        buildDifFilters({}),
      );

      expect(oversizedCount).toBe(0);
      expect(prepared).toHaveLength(1);
      expect(prepared[0]?.debugId).toBe(expected?.debugId);
      expect(prepared[0]?.objects).toEqual([expected]);
      expect(prepared[0]?.content).toMatchObject({
        path: copy,
        size: 2 ** 31 + 4096,
      });
    },
    60_000,
  );
});
