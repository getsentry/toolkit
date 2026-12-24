/**
 * Read the metadata of PDB and ELF debug files without loading them.
 *
 * symbolic parses a debug file from one in-memory buffer, so the CLI used to
 * read each file whole: past 2 GiB it cannot, and below that a large file
 * costs its full size in memory twice (the buffer and its copy in WASM). The
 * metadata the scan needs lives in a few small parts of these formats, so this
 * module reads just those parts from disk.
 *
 * The rules mirror symbolic's `PdbObject` and `ElfObject` (symbolic-debuginfo
 * 14), including where its parser gives up part way, so a probed file gets the
 * same debug id and features as a parsed one. `probe.test.ts` checks that on
 * fixtures. This is a stopgap until symbolic can read files this way itself.
 */

import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import type { DifObjectInfo } from "./index.js";

// oxlint-disable no-bitwise -- these binary formats pack flags and indices into bit fields

/** Formats {@link probeDebugFile} reads. */
export const PROBED_FORMATS: ReadonlySet<string> = new Set(["pdb", "elf"]);

const NIL_DEBUG_ID = "00000000-0000-0000-0000-000000000000";

/**
 * The most bytes one read may allocate. Real metadata structures are far
 * smaller; a size field asking for more is either corrupt or hostile, so the
 * probe gives up instead of allocating whatever the file claims.
 */
const MAX_READ_SIZE = 64 * 1024 * 1024;

/** A read asked for more than {@link MAX_READ_SIZE}. */
class ReadLimitError extends Error {
  constructor(length: number) {
    super(`Refusing to read ${length} bytes of debug file metadata`);
    this.name = "ReadLimitError";
  }
}

/** Random-access reads within a file of known size. */
class FileReader {
  readonly #fh: FileHandle;
  readonly size: number;

  constructor(fh: FileHandle, size: number) {
    this.#fh = fh;
    this.size = size;
  }

  /** Whether `length` bytes at `offset` lie within the file. */
  contains(offset: number, length: number): boolean {
    return (
      Number.isSafeInteger(offset) &&
      Number.isSafeInteger(length) &&
      offset >= 0 &&
      length >= 0 &&
      offset + length <= this.size
    );
  }

  /**
   * Read exactly `length` bytes at `offset`, or `null` if they run past the
   * end.
   *
   * @throws {ReadLimitError} If `length` exceeds {@link MAX_READ_SIZE}.
   */
  async read(offset: number, length: number): Promise<Buffer | null> {
    if (!this.contains(offset, length)) {
      return null;
    }
    if (length > MAX_READ_SIZE) {
      throw new ReadLimitError(length);
    }
    const buf = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
      // oxlint-disable-next-line no-await-in-loop -- a short read continues where the last one stopped
      const { bytesRead } = await this.#fh.read(
        buf,
        done,
        length - done,
        offset + done,
      );
      if (bytesRead === 0) {
        return null;
      }
      done += bytesRead;
    }
    return buf;
  }
}

/**
 * Read the metadata of a PDB or ELF file from disk.
 *
 * @param path - The file to read.
 * @param format - Its format, from the header peek: `pdb` or `elf`.
 * @returns The object's metadata, or `null` when the file is not one this
 *   reader understands, such as a truncated or malformed file, or one whose
 *   metadata claims more than {@link MAX_READ_SIZE} bytes. Callers fall back
 *   to symbolic when the file fits in memory.
 */
export async function probeDebugFile(
  path: string,
  format: string,
): Promise<DifObjectInfo | null> {
  if (format === "pdb") {
    return await withFileReader(path, probePdb);
  }
  if (format === "elf") {
    return await withFileReader(path, probeElf);
  }
  return null;
}

/**
 * List the source files a PDB references, without loading the PDB.
 *
 * symbolic takes the list from every module's line program. The debug
 * information stream (DBI) also has it in one place, so this reads only that.
 *
 * @param path - The PDB to read.
 * @returns Each distinct path once, normalized like symbolic's
 *   `FileEntry::abs_path_str`, or `null` when the PDB is malformed or its
 *   metadata claims more than {@link MAX_READ_SIZE} bytes.
 */
export async function listPdbSourcePaths(
  path: string,
): Promise<string[] | null> {
  return await withFileReader(path, readPdbSourcePaths);
}

/** Run `fn` on an open file; `null` if it hits the read limit. */
async function withFileReader<T>(
  path: string,
  fn: (reader: FileReader) => Promise<T | null>,
): Promise<T | null> {
  const fh = await open(path, "r");
  try {
    const { size } = await fh.stat();
    return await fn(new FileReader(fh, size));
  } catch (err) {
    if (err instanceof ReadLimitError) {
      return null;
    }
    throw err;
  } finally {
    await fh.close();
  }
}

/** SHA-1 of a whole file, read as a stream. */
export async function sha1File(path: string): Promise<string> {
  const hash = createHash("sha1");
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

/** Format 16 bytes as a lowercase hyphenated UUID. */
function formatUuid(bytes: Uint8Array): string {
  const hex = Buffer.from(bytes).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

// ── PDB ─────────────────────────────────────────────────────────────

const MSF_MAGIC = Buffer.from(
  "Microsoft C/C++ MSF 7.00\r\n\x1aDS\0\0\0",
  "latin1",
);
const MSF_HEADER_SIZE = 4096;
const PDB_INFO_STREAM = 1;
const DBI_STREAM = 3;
const DBI_HEADER_SIZE = 64;

/** symbolic's `arch_from_machine`, keyed by the DBI machine type. */
const PDB_ARCHES: Record<number, string> = {
  0x14c: "x86",
  0x8664: "x86_64",
  0x1c0: "arm",
  0xaa64: "arm64",
  0x1f0: "ppc",
};

/** A PDB's MSF container: its page size, valid page range, and stream table. */
type Msf = {
  pageSize: number;
  pagesUsed: number;
  streamTable: Buffer;
};

/**
 * Read the first `length` bytes of the data stored in `pages`, or `null` when
 * a page number is out of range or the data runs past the end of the file.
 *
 * @throws {ReadLimitError} If `length` exceeds {@link MAX_READ_SIZE}, which
 *   each page read alone would not catch.
 */
async function readPages(
  reader: FileReader,
  msf: Pick<Msf, "pageSize" | "pagesUsed">,
  pages: number[],
  length: number,
): Promise<Buffer | null> {
  if (length > MAX_READ_SIZE) {
    throw new ReadLimitError(length);
  }
  if (pages.some((page) => page === 0 || page > msf.pagesUsed)) {
    return null;
  }
  const parts: Buffer[] = [];
  let remaining = length;
  for (const page of pages) {
    if (remaining === 0) {
      break;
    }
    const size = Math.min(remaining, msf.pageSize);
    // oxlint-disable-next-line no-await-in-loop -- pages are read in order
    const part = await reader.read(page * msf.pageSize, size);
    if (!part) {
      return null;
    }
    parts.push(part);
    remaining -= size;
  }
  return remaining === 0 ? Buffer.concat(parts) : null;
}

/** Open the MSF container of a big (7.00) PDB, as the `pdb2` crate does. */
async function openMsf(reader: FileReader): Promise<Msf | null> {
  const header = await reader.read(0, MSF_HEADER_SIZE);
  if (!header?.subarray(0, MSF_MAGIC.length).equals(MSF_MAGIC)) {
    return null;
  }
  const pageSize = header.readUInt32LE(32);
  const pagesUsed = header.readUInt32LE(40);
  const directorySize = header.readUInt32LE(44);
  if (
    (pageSize & (pageSize - 1)) !== 0 ||
    pageSize < 0x100 ||
    pageSize > 128 * 0x10000
  ) {
    return null;
  }
  if (directorySize > MAX_READ_SIZE) {
    throw new ReadLimitError(directorySize);
  }
  const msf = { pageSize, pagesUsed };

  // The header lists the pages that list the stream table's pages.
  const tablePages = Math.ceil(directorySize / pageSize);
  const listPages = Math.ceil((tablePages * 4) / pageSize);
  if (52 + listPages * 4 > MSF_HEADER_SIZE) {
    return null;
  }
  const listPageNumbers: number[] = [];
  for (let i = 0; i < listPages; i++) {
    listPageNumbers.push(header.readUInt32LE(52 + i * 4));
  }
  const list = await readPages(reader, msf, listPageNumbers, tablePages * 4);
  if (!list) {
    return null;
  }
  const tablePageNumbers: number[] = [];
  for (let i = 0; i < tablePages; i++) {
    tablePageNumbers.push(list.readUInt32LE(i * 4));
  }
  const streamTable = await readPages(
    reader,
    msf,
    tablePageNumbers,
    directorySize,
  );
  return streamTable ? { ...msf, streamTable } : null;
}

/** One stream of an MSF container: its size in bytes and the pages it spans. */
type MsfStream = { size: number; pages: number[] };

/** Find a stream in the stream table, or `null` if it is missing or broken. */
function findStream(msf: Msf, index: number): MsfStream | null {
  const table = msf.streamTable;
  if (table.length < 4) {
    return null;
  }
  const count = table.readUInt32LE(0);
  if (index >= count || table.length < 4 + count * 4) {
    return null;
  }
  // Page numbers follow the size table, stream by stream; absent streams
  // (size 0xffffffff) own none.
  let pageIndex = 4 + count * 4;
  for (let i = 0; i < index; i++) {
    const size = table.readUInt32LE(4 + i * 4);
    if (size !== 0xff_ff_ff_ff) {
      pageIndex += Math.ceil(size / msf.pageSize) * 4;
    }
  }
  const size = table.readUInt32LE(4 + index * 4);
  if (size === 0xff_ff_ff_ff) {
    return null;
  }
  const pageCount = Math.ceil(size / msf.pageSize);
  if (pageIndex + pageCount * 4 > table.length) {
    return null;
  }
  // pdb2 rejects the stream if any of its page numbers is out of range, even
  // one that is never read.
  const pages: number[] = [];
  for (let i = 0; i < pageCount; i++) {
    const page = table.readUInt32LE(pageIndex + i * 4);
    if (page === 0 || page > msf.pagesUsed) {
      return null;
    }
    pages.push(page);
  }
  return { size, pages };
}

/**
 * Read exactly `length` bytes at `offset` in a stream, or `null` if they run
 * past its end.
 */
async function readStream(
  reader: FileReader,
  msf: Msf,
  stream: MsfStream,
  offset: number,
  length: number,
): Promise<Buffer | null> {
  if (length < 0 || offset + length > stream.size) {
    return null;
  }
  const skipped = offset % msf.pageSize;
  const pages = stream.pages.slice(
    Math.floor(offset / msf.pageSize),
    Math.ceil((offset + length) / msf.pageSize),
  );
  const data = await readPages(reader, msf, pages, skipped + length);
  return data?.subarray(skipped) ?? null;
}

/**
 * Read the header of the debug information stream (DBI), or `null` if it is
 * missing or old-style (signature not -1), which symbolic rejects too.
 */
async function readDbiHeader(
  reader: FileReader,
  msf: Msf,
  dbi: MsfStream,
): Promise<Buffer | null> {
  const header = await readStream(reader, msf, dbi, 0, DBI_HEADER_SIZE);
  return header?.readUInt32LE(0) === 0xff_ff_ff_ff ? header : null;
}

/**
 * Read a PDB's metadata from its PDB information stream (GUID and age) and
 * its debug information stream (DBI: age and machine type). Mirrors
 * `PdbObject` in symbolic-debuginfo.
 */
async function probePdb(reader: FileReader): Promise<DifObjectInfo | null> {
  const msf = await openMsf(reader);
  if (!msf) {
    return null;
  }
  const infoStream = findStream(msf, PDB_INFO_STREAM);
  const dbiStream = findStream(msf, DBI_STREAM);
  if (!(infoStream && dbiStream)) {
    return null;
  }
  const info = await readStream(reader, msf, infoStream, 0, 28);
  const dbi = await readDbiHeader(reader, msf, dbiStream);
  if (!(info && dbi)) {
    return null;
  }

  // The GUID's first three fields are little-endian on disk.
  const guid = Buffer.alloc(16);
  guid.writeUInt32BE(info.readUInt32LE(12), 0);
  guid.writeUInt16BE(info.readUInt16LE(16), 4);
  guid.writeUInt16BE(info.readUInt16LE(18), 6);
  info.copy(guid, 8, 20, 28);

  // Prefer the DBI age: tools that rewrite a PDB bump the info stream's age,
  // while the DBI keeps the one that matches the executable. 0 means unset.
  const age = dbi.readUInt32LE(8) || info.readUInt32LE(8);
  const debugId =
    age > 0 ? `${formatUuid(guid)}-${age.toString(16)}` : formatUuid(guid);
  const arch = PDB_ARCHES[dbi.readUInt16LE(58)] ?? "unknown";

  return {
    debugId,
    codeId: null,
    arch,
    fileFormat: "pdb",
    kind: "dbg",
    hasSymbols: true,
    hasDebugInfo: true,
    // symbolic assumes every 32-bit x86 PDB has unwind info.
    hasUnwindInfo: arch === "x86",
    hasSources: false,
  };
}

/** Bytes of the DBI file name offsets to read at a time. */
const NAME_OFFSETS_BLOCK_SIZE = 1 << 20;

/**
 * Read a PDB's source paths from the file info part of its DBI stream: the
 * module count (and a file count that overflows, so it is unused), a file
 * index and a file count per module, then one name offset per file of each
 * module, then the names.
 */
async function readPdbSourcePaths(
  reader: FileReader,
): Promise<string[] | null> {
  const msf = await openMsf(reader);
  const dbi = msf && findStream(msf, DBI_STREAM);
  const header = dbi && (await readDbiHeader(reader, msf, dbi));
  if (!header) {
    return null;
  }
  // The module info, section contributions, and section map come first.
  const start =
    DBI_HEADER_SIZE +
    header.readUInt32LE(24) +
    header.readUInt32LE(28) +
    header.readUInt32LE(32);
  const size = header.readUInt32LE(36);
  if (size === 0) {
    return [];
  }
  const moduleCount = (
    await readStream(reader, msf, dbi, start, 4)
  )?.readUInt16LE(0);
  if (moduleCount === undefined) {
    return null;
  }
  const fileCounts = await readStream(
    reader,
    msf,
    dbi,
    start + 4 + moduleCount * 2,
    moduleCount * 2,
  );
  if (!fileCounts) {
    return null;
  }
  let fileCount = 0;
  for (let i = 0; i < moduleCount; i++) {
    fileCount += fileCounts.readUInt16LE(i * 2);
  }
  const offsetsStart = start + 4 + moduleCount * 4;
  const namesStart = offsetsStart + fileCount * 4;
  const names = await readStream(
    reader,
    msf,
    dbi,
    namesStart,
    start + size - namesStart,
  );
  if (!names) {
    return null;
  }

  // Every module lists each header it includes, so there are far more offsets
  // than names.
  const seen = new Set<number>();
  const paths = new Set<string>();
  for (let at = offsetsStart; at < namesStart; at += NAME_OFFSETS_BLOCK_SIZE) {
    // oxlint-disable-next-line no-await-in-loop -- one block in memory at a time
    const block = await readStream(
      reader,
      msf,
      dbi,
      at,
      Math.min(NAME_OFFSETS_BLOCK_SIZE, namesStart - at),
    );
    if (!block) {
      return null;
    }
    for (let i = 0; i < block.length; i += 4) {
      const offset = block.readUInt32LE(i);
      if (seen.has(offset)) {
        continue;
      }
      seen.add(offset);
      // An offset into the middle of a name is corrupt. Accepting those would
      // also let a small file expand to far more text than it holds.
      if (offset >= names.length || (offset > 0 && names[offset - 1] !== 0)) {
        return null;
      }
      const end = names.indexOf(0, offset);
      paths.add(
        cleanPath(names.toString("utf8", offset, end < 0 ? undefined : end)),
      );
    }
  }
  return [...paths];
}

/**
 * Normalize a path the way symbolic's `clean_path` does: resolve `.` and `..`
 * and use one kind of separator. Sentry looks a source file up in a bundle by
 * the path symbolic reports for it, so the two must match exactly.
 */
export function cleanPath(path: string): string {
  const separator =
    /^[a-z]:(?:[\\/]|$)/i.test(path) ||
    path.startsWith("//") ||
    path.includes("\\")
      ? "\\"
      : "/";
  const segments = path.split(/[\\/]/);
  while (segments.at(-1) === "") {
    segments.pop();
  }
  const cleaned: string[] = [];
  // Once a path climbs above its start, symbolic keeps every later `..`.
  let pastRoot = false;
  for (const segment of segments) {
    if (segment === ".") {
      continue;
    }
    if (segment !== "..") {
      cleaned.push(segment);
    } else if (pastRoot || cleaned.length === 0) {
      pastRoot = true;
      cleaned.push(segment);
    } else {
      cleaned.pop();
      // symbolic drops the leading separator once `..` reaches the root.
      if (cleaned.length === 1 && cleaned[0] === "") {
        cleaned.pop();
      }
    }
  }
  return cleaned.join(separator);
}

// ── ELF ─────────────────────────────────────────────────────────────

const PT_LOAD = 1;
const PT_DYNAMIC = 2;
const PT_INTERP = 3;
const PT_NOTE = 4;
const PT_SCE_DYNLIBDATA = 0x61_00_00_00;
const SHT_SYMTAB = 2;
const SHT_NOTE = 7;
const SHT_NOBITS = 8;
const SHT_DYNSYM = 11;
const SHF_COMPRESSED = 0x800;
const DT_NULL = 0;
const DT_PLTRELSZ = 2;
const DT_HASH = 4;
const DT_STRTAB = 5;
const DT_SYMTAB = 6;
const DT_RELA = 7;
const DT_RELASZ = 8;
const DT_STRSZ = 10;
const DT_REL = 17;
const DT_RELSZ = 18;
const DT_PLTREL = 20;
const DT_JMPREL = 23;
const DT_GNU_HASH = 0x6f_ff_fe_f5;
const NT_GNU_BUILD_ID = 3;
const EM_S390 = 22;
const EM_FAKE_ALPHA = 41;
const PAGE_SIZE = 4096;
/** The longest PT_INTERP path read; real ones are tens of bytes. */
const MAX_INTERPRETER_SIZE = 64 * 1024;
/** Reloc tables are scanned in blocks of this many bytes. */
const RELOC_BLOCK_SIZE = 1 << 20;

/** symbolic's ELF `arch`, keyed by `e_machine`; MIPS depends on `e_flags`. */
const ELF_ARCHES: Record<number, string> = {
  3: "x86",
  62: "x86_64",
  183: "arm64",
  40: "arm",
  20: "ppc",
  21: "ppc64",
};

/** symbolic's ELF `kind`, keyed by `e_type`. */
const ELF_KINDS: Record<number, string> = {
  0: "none",
  1: "rel",
  2: "exe",
  3: "lib",
  4: "dump",
  0xfe_10: "exe",
  0xfe_18: "lib",
};

/** Reads fixed-size integers of one ELF file's word size and byte order. */
class ElfCodec {
  readonly is64: boolean;
  readonly le: boolean;

  constructor(is64: boolean, le: boolean) {
    this.is64 = is64;
    this.le = le;
  }

  u16(buf: Buffer, at: number): number {
    return this.le ? buf.readUInt16LE(at) : buf.readUInt16BE(at);
  }

  u32(buf: Buffer, at: number): number {
    return this.le ? buf.readUInt32LE(at) : buf.readUInt32BE(at);
  }

  /** A 64-bit value as a number; past 2^53 it can't be a file offset anyway. */
  u64(buf: Buffer, at: number): number {
    const value = this.le ? buf.readBigUInt64LE(at) : buf.readBigUInt64BE(at);
    return value > BigInt(Number.MAX_SAFE_INTEGER)
      ? Number.POSITIVE_INFINITY
      : Number(value);
  }

  /** A word-sized value: 64-bit in ELF64, 32-bit in ELF32. */
  word(buf: Buffer, at: number): number {
    return this.is64 ? this.u64(buf, at) : this.u32(buf, at);
  }
}

type ProgramHeader = {
  type: number;
  offset: number;
  vaddr: number;
  filesz: number;
  memsz: number;
  align: number;
};

type SectionHeader = {
  name: number;
  type: number;
  flags: number;
  offset: number;
  size: number;
  link: number;
  addralign: number;
  entsize: number;
};

function parseProgramHeader(
  c: ElfCodec,
  buf: Buffer,
  at: number,
): ProgramHeader {
  return c.is64
    ? {
        type: c.u32(buf, at),
        offset: c.u64(buf, at + 8),
        vaddr: c.u64(buf, at + 16),
        filesz: c.u64(buf, at + 32),
        memsz: c.u64(buf, at + 40),
        align: c.u64(buf, at + 48),
      }
    : {
        type: c.u32(buf, at),
        offset: c.u32(buf, at + 4),
        vaddr: c.u32(buf, at + 8),
        filesz: c.u32(buf, at + 16),
        memsz: c.u32(buf, at + 20),
        align: c.u32(buf, at + 28),
      };
}

function parseSectionHeader(
  c: ElfCodec,
  buf: Buffer,
  at: number,
): SectionHeader {
  return c.is64
    ? {
        name: c.u32(buf, at),
        type: c.u32(buf, at + 4),
        flags: c.u64(buf, at + 8),
        offset: c.u64(buf, at + 24),
        size: c.u64(buf, at + 32),
        link: c.u32(buf, at + 40),
        addralign: c.u64(buf, at + 48),
        entsize: c.u64(buf, at + 56),
      }
    : {
        name: c.u32(buf, at),
        type: c.u32(buf, at + 4),
        flags: c.u32(buf, at + 8),
        offset: c.u32(buf, at + 16),
        size: c.u32(buf, at + 20),
        link: c.u32(buf, at + 24),
        addralign: c.u32(buf, at + 32),
        entsize: c.u32(buf, at + 36),
      };
}

/** Decode UTF-8, or `null` when the bytes are not valid UTF-8. */
function decodeUtf8(bytes: Buffer): string | null {
  return isUtf8(bytes) ? bytes.toString("utf8") : null;
}

/** goblin's `vm_to_offset`: map a virtual address to a file offset via PT_LOAD. */
function vmToOffset(phdrs: ProgramHeader[], address: number): number | null {
  for (const ph of phdrs) {
    if (ph.type === PT_LOAD && address >= ph.vaddr) {
      const offset = address - ph.vaddr;
      if (offset < ph.memsz) {
        return ph.offset + offset;
      }
    }
  }
  return null;
}

/** An ELF file's headers, plus what symbolic's parser derives from them. */
type ElfFile = {
  reader: FileReader;
  c: ElfCodec;
  /** The ELF file header. */
  header: Buffer;
  phdrs: ProgramHeader[];
  shdrs: SectionHeader[];
  /** The section name table, or `null` when symbolic couldn't load it. */
  shstrtab: Buffer | null;
  interpreter: boolean;
  symbolCount: number;
  dynamicSymbolCount: number;
};

/**
 * symbolic's `get_strtab`: a string table section. `null` means none (an index
 * past the section headers); `undefined` means a parse error, because the
 * table lies outside the file.
 */
async function loadStrtab(
  reader: FileReader,
  shdrs: SectionHeader[],
  index: number,
): Promise<Buffer | null | undefined> {
  const sh = shdrs[index];
  if (!sh) {
    return null;
  }
  return (await reader.read(sh.offset, sh.size)) ?? undefined;
}

/** goblin's `Symtab::parse` bounds checks for `count` symbols at `offset`. */
function symtabInFile(
  elf: Pick<ElfFile, "reader" | "c">,
  offset: number,
  count: number,
): boolean {
  const symSize = elf.c.is64 ? 24 : 16;
  return (
    offset < elf.reader.size && count * symSize <= elf.reader.size - offset
  );
}

/** symbolic's `gnu_hash_len`: the symbol count a DT_GNU_HASH table implies. */
async function gnuHashLength(
  elf: Pick<ElfFile, "reader" | "c">,
  offset: number,
): Promise<number | null> {
  const { reader, c } = elf;
  const head = await reader.read(offset, 12);
  if (!head) {
    return null;
  }
  const bucketCount = c.u32(head, 0);
  const minChain = c.u32(head, 4);
  const bloomSize = c.u32(head, 8);
  if (bucketCount === 0 || minChain === 0 || bloomSize === 0) {
    return null;
  }
  const bucketsOffset = offset + 16 + bloomSize * (c.is64 ? 8 : 4);
  const buckets = await reader.read(bucketsOffset, bucketCount * 4);
  if (!buckets) {
    return null;
  }
  let maxChain = 0;
  for (let i = 0; i < bucketCount; i++) {
    maxChain = Math.max(maxChain, c.u32(buckets, i * 4));
  }
  if (maxChain < minChain) {
    return 0;
  }
  let chainOffset = bucketsOffset + bucketCount * 4 + (maxChain - minChain) * 4;
  while (true) {
    // oxlint-disable-next-line no-await-in-loop -- walks one hash chain to its end marker
    const entry = await reader.read(chainOffset, 4);
    if (!entry) {
      return null;
    }
    maxChain += 1;
    chainOffset += 4;
    if ((c.u32(entry, 0) & 1) !== 0) {
      return maxChain;
    }
  }
}

/** The largest symbol index referenced by a relocation table, or `null` if unreadable. */
async function maxRelocSymbol(
  elf: Pick<ElfFile, "reader" | "c">,
  offset: number,
  size: number,
  isRela: boolean,
): Promise<number | null> {
  const { reader, c } = elf;
  if (size === 0) {
    return 0;
  }
  if (!reader.contains(offset, size)) {
    return null;
  }
  const entrySize = c.is64 ? (isRela ? 24 : 16) : isRela ? 12 : 8;
  const count = Math.floor(size / entrySize);
  const perBlock = Math.max(1, Math.floor(RELOC_BLOCK_SIZE / entrySize));
  let max = 0;
  for (let first = 0; first < count; first += perBlock) {
    const n = Math.min(perBlock, count - first);
    // oxlint-disable-next-line no-await-in-loop -- scans a large table one block at a time
    const block = await reader.read(offset + first * entrySize, n * entrySize);
    if (!block) {
      return null;
    }
    for (let i = 0; i < n; i++) {
      const at = i * entrySize;
      // r_sym is the high 32 bits of r_info in ELF64, the high 24 in ELF32.
      const sym = c.is64
        ? c.u32(block, at + (c.le ? 12 : 8))
        : c.u32(block, at + 4) >>> 8;
      max = Math.max(max, sym);
    }
  }
  return max;
}

/**
 * Count the dynamic symbols reachable through PT_DYNAMIC, as symbolic's ELF
 * parser does. `undefined` means it stops parsing at this point, leaving no
 * dynamic symbols.
 */
async function dynamicSymbolCount(
  elf: Pick<ElfFile, "reader" | "c" | "phdrs">,
  eMachine: number,
): Promise<number | undefined> {
  const { reader, c, phdrs } = elf;
  const dynamic = phdrs.find((ph) => ph.type === PT_DYNAMIC);
  if (!dynamic) {
    return 0;
  }
  const dynSize = c.is64 ? 16 : 8;
  let entries: Buffer = Buffer.alloc(0);
  if (dynamic.filesz > 0) {
    const read = await reader.read(dynamic.offset, dynamic.filesz);
    if (!read) {
      return undefined;
    }
    entries = read;
  }
  const values = new Map<number, number>();
  const count = Math.floor(dynamic.filesz / dynSize);
  for (let i = 0; i < count; i++) {
    const tag = c.word(entries, i * dynSize);
    const value = c.word(entries, i * dynSize + dynSize / 2);
    values.set(tag, value);
    if (tag === DT_NULL) {
      break;
    }
  }
  const address = (tag: number): number | null => {
    const value = values.get(tag);
    return value === undefined ? null : vmToOffset(phdrs, value);
  };
  const size = (tag: number): number => values.get(tag) ?? 0;

  const strtab = address(DT_STRTAB) ?? 0;
  if (!reader.contains(strtab, size(DT_STRSZ))) {
    return undefined;
  }
  const relocTables = [
    [address(DT_RELA) ?? 0, size(DT_RELASZ), true],
    [address(DT_REL) ?? 0, size(DT_RELSZ), false],
    [address(DT_JMPREL) ?? 0, size(DT_PLTRELSZ), size(DT_PLTREL) === DT_RELA],
  ] as const;
  for (const [offset, length] of relocTables) {
    if (length !== 0 && !reader.contains(offset, length)) {
      return undefined;
    }
  }

  let symbolCount = 0;
  const gnuHash = address(DT_GNU_HASH);
  const hash = address(DT_HASH);
  if (gnuHash !== null) {
    const length = await gnuHashLength(elf, gnuHash);
    if (length === null) {
      return undefined;
    }
    symbolCount = length;
  } else if (hash !== null) {
    const wide = (eMachine === EM_FAKE_ALPHA || eMachine === EM_S390) && c.is64;
    const nchain = await reader.read(hash + 4, wide ? 8 : 4);
    if (!nchain) {
      return undefined;
    }
    symbolCount = wide ? c.u64(nchain, 0) : c.u32(nchain, 0);
  }

  let maxSymbol = 0;
  for (const [offset, length, isRela] of relocTables) {
    // oxlint-disable-next-line no-await-in-loop -- three tables, scanned in turn
    const max = await maxRelocSymbol(elf, offset, length, isRela);
    if (max === null) {
      return undefined;
    }
    maxSymbol = Math.max(maxSymbol, max);
  }
  if (maxSymbol !== 0) {
    symbolCount = Math.max(symbolCount, maxSymbol + 1);
  }

  const symtab = address(DT_SYMTAB) ?? 0;
  return symtabInFile(elf, symtab, symbolCount) ? symbolCount : undefined;
}

/**
 * Parse an ELF file's headers and symbol table sizes, following symbolic's
 * `Elf::parse`. Where that returns a partial object, the counts it had not
 * reached yet stay 0. `null` means symbolic rejects the file.
 */
async function parseElf(reader: FileReader): Promise<ElfFile | null> {
  const ident = await reader.read(0, 16);
  if (ident?.readUInt32BE(0) !== 0x7f_45_4c_46) {
    return null;
  }
  const elfClass = ident[4];
  const elfData = ident[5];
  if ((elfClass !== 1 && elfClass !== 2) || (elfData !== 1 && elfData !== 2)) {
    return null;
  }
  const c = new ElfCodec(elfClass === 2, elfData === 1);
  const header = await reader.read(0, c.is64 ? 64 : 52);
  if (!header) {
    return null;
  }
  const phoff = c.word(header, c.is64 ? 32 : 28);
  const shoff = c.word(header, c.is64 ? 40 : 32);
  const phnum = c.u16(header, c.is64 ? 56 : 44);
  const shnum = c.u16(header, c.is64 ? 60 : 48);
  const shstrndx = c.u16(header, c.is64 ? 62 : 50);
  const eMachine = c.u16(header, 18);

  const phSize = c.is64 ? 56 : 32;
  if (phnum > reader.size / phSize) {
    return null;
  }
  const phBytes = await reader.read(phoff, phnum * phSize);
  if (!phBytes) {
    return null;
  }
  const phdrs: ProgramHeader[] = [];
  for (let i = 0; i < phnum; i++) {
    phdrs.push(parseProgramHeader(c, phBytes, i * phSize));
  }

  // symbolic keeps the interpreter path only when it is valid UTF-8. A path
  // longer than MAX_INTERPRETER_SIZE is not read and counts as none.
  let interpreter = false;
  for (const ph of phdrs) {
    if (ph.type === PT_INTERP && ph.filesz !== 0) {
      const bytes =
        ph.filesz - 1 <= MAX_INTERPRETER_SIZE
          ? // oxlint-disable-next-line no-await-in-loop -- there is at most one PT_INTERP in practice
            await reader.read(ph.offset, ph.filesz - 1)
          : null;
      interpreter = bytes !== null && decodeUtf8(bytes) !== null;
    }
  }

  // A count of 0 with a nonzero offset means the count is in the first
  // (null) section header's sh_size, because it overflows e_shnum.
  const shSize = c.is64 ? 64 : 40;
  const shdrs: SectionHeader[] = [];
  if (shoff !== 0) {
    const first = await reader.read(shoff, shSize);
    if (!first) {
      return null;
    }
    const count = shnum || parseSectionHeader(c, first, 0).size;
    if (count > reader.size / shSize) {
      return null;
    }
    const shBytes = await reader.read(shoff, Math.max(count, 1) * shSize);
    if (!shBytes) {
      return null;
    }
    for (let i = 0; i < Math.max(count, 1); i++) {
      shdrs.push(parseSectionHeader(c, shBytes, i * shSize));
    }
  }

  const elf: ElfFile = {
    reader,
    c,
    header,
    phdrs,
    shdrs,
    shstrtab: null,
    interpreter,
    symbolCount: 0,
    dynamicSymbolCount: 0,
  };

  const shstrtab = await loadStrtab(reader, shdrs, shstrndx);
  if (shstrtab === undefined) {
    return elf;
  }
  elf.shstrtab = shstrtab;

  for (const sh of shdrs) {
    if (sh.type !== SHT_SYMTAB) {
      continue;
    }
    const count = sh.entsize ? Math.floor(sh.size / sh.entsize) : 0;
    if (!symtabInFile(elf, sh.offset, count)) {
      return elf;
    }
    elf.symbolCount = count;
    // symbolic stops at the first string table outside the file.
    const strtab = shdrs[sh.link];
    if (strtab && !reader.contains(strtab.offset, strtab.size)) {
      return elf;
    }
  }

  const dynamicCount = await dynamicSymbolCount(elf, eMachine);
  if (dynamicCount === undefined) {
    return elf;
  }
  elf.dynamicSymbolCount = dynamicCount;

  // With no dynamic symbols through PT_DYNAMIC, symbolic falls back to the
  // first SHT_DYNSYM section.
  if (elf.dynamicSymbolCount === 0) {
    const sh = shdrs.find((h) => h.type === SHT_DYNSYM);
    if (sh) {
      const count = sh.entsize ? Math.floor(sh.size / sh.entsize) : 0;
      if (symtabInFile(elf, sh.offset, count)) {
        elf.dynamicSymbolCount = count;
      }
    }
  }
  return elf;
}

/** A section's name from the section name table, or `null`. */
function sectionName(elf: ElfFile, sh: SectionHeader): string | null {
  const table = elf.shstrtab;
  if (!table || sh.name >= table.length) {
    return null;
  }
  const end = table.indexOf(0, sh.name);
  return decodeUtf8(table.subarray(sh.name, end === -1 ? table.length : end));
}

type FoundSection = { compressed: boolean; offset: number; size: number };

/**
 * symbolic's `find_section`: the first section named `.<name>` or `.z<name>`
 * (old-style compressed). As there, a match whose data runs past the end of
 * the file ends the search with no result.
 */
function findSection(elf: ElfFile, name: string): FoundSection | null {
  for (const sh of elf.shdrs) {
    if (sh.type === SHT_NOBITS) {
      continue;
    }
    const full = sectionName(elf, sh);
    if (full === null || sh.offset === 0 || full === "") {
      continue;
    }
    let compressed: boolean;
    let bare: string;
    if (full.startsWith(".z")) {
      compressed = true;
      bare = full.slice(2);
    } else if (full.startsWith(".")) {
      compressed = (sh.flags & SHF_COMPRESSED) !== 0;
      bare = full.slice(1);
    } else {
      continue;
    }
    if (bare !== name) {
      continue;
    }
    if (!elf.reader.contains(sh.offset, sh.size)) {
      return null;
    }
    return { compressed, offset: sh.offset, size: sh.size };
  }
  return null;
}

/** A note area to scan: from `offset` up to `end`, with notes aligned to `align`. */
type NoteArea = { offset: number; end: number; align: number };

/**
 * goblin's note iterator: the first NT_GNU_BUILD_ID descriptor in `areas`.
 * `undefined` means none was found; any malformed note ends the whole search.
 */
async function findBuildIdNote(
  reader: FileReader,
  c: ElfCodec,
  areas: NoteArea[],
): Promise<Buffer | undefined> {
  for (const area of areas) {
    const align = Math.max(area.align, 4);
    if (align !== 4 && align !== 8) {
      // goblin rejects this alignment when it reads a note, which ends the
      // search; an empty area has no note to read.
      if (area.offset < area.end) {
        return undefined;
      }
      continue;
    }
    const pad = (n: number) => Math.ceil(n / align) * align;
    let offset = area.offset;
    while (offset < area.end) {
      // oxlint-disable-next-line no-await-in-loop -- notes are walked in order
      const header = await reader.read(offset, 12);
      if (!header) {
        return undefined;
      }
      const namesz = c.u32(header, 0);
      const descsz = c.u32(header, 4);
      const type = c.u32(header, 8);
      // oxlint-disable-next-line no-await-in-loop -- notes are walked in order
      const name = await reader.read(offset + 12, Math.max(namesz - 1, 0));
      if (!name || decodeUtf8(name) === null) {
        return undefined;
      }
      // The name includes its NUL terminator.
      const descOffset = pad(12 + namesz);
      // oxlint-disable-next-line no-await-in-loop -- notes are walked in order
      const desc = await reader.read(offset + descOffset, descsz);
      if (!desc) {
        return undefined;
      }
      if (type === NT_GNU_BUILD_ID) {
        return desc;
      }
      offset += pad(descOffset + descsz);
    }
  }
  return undefined;
}

/** symbolic's `find_build_id`. */
async function findBuildId(elf: ElfFile): Promise<Buffer | null> {
  const { reader, c } = elf;
  const fromSegments = await findBuildIdNote(
    reader,
    c,
    elf.phdrs
      .filter((ph) => ph.type === PT_NOTE)
      .map((ph) => ({
        offset: ph.offset,
        end: ph.offset + ph.filesz,
        align: ph.align,
      })),
  );
  if (fromSegments) {
    return fromSegments;
  }
  const fromSections = await findBuildIdNote(
    reader,
    c,
    elf.shdrs
      .filter(
        (sh) =>
          sh.type === SHT_NOTE && sectionName(elf, sh) === ".note.gnu.build-id",
      )
      .map((sh) => ({
        offset: sh.offset,
        end: sh.offset + sh.size,
        align: sh.addralign,
      })),
  );
  if (fromSections) {
    return fromSections;
  }
  const sce = elf.phdrs.find(
    (ph) => ph.type === PT_SCE_DYNLIBDATA && ph.filesz >= 20,
  );
  return sce ? await reader.read(sce.offset, 20) : null;
}

/**
 * symbolic's `compute_debug_id`: the first 16 bytes of `identifier` as a
 * UUID, with the first three fields byte-swapped for little-endian files.
 */
function elfDebugId(c: ElfCodec, identifier: Uint8Array): string {
  const data = Buffer.alloc(16);
  data.set(identifier.subarray(0, 16));
  if (c.le) {
    data.subarray(0, 4).reverse();
    data.subarray(4, 6).reverse();
    data.subarray(6, 8).reverse();
  }
  return formatUuid(data);
}

/** symbolic's `has_unwind_info` check for one of `eh_frame` or `debug_frame`. */
async function hasUnwindSection(elf: ElfFile, name: string): Promise<boolean> {
  const section = findSection(elf, name);
  if (!section) {
    return false;
  }
  // A compressed section is taken to hold more than an end marker.
  if (section.compressed) {
    return true;
  }
  if (section.size <= 4) {
    return false;
  }
  const head = await elf.reader.read(section.offset, 4);
  return head !== null && head.readUInt32BE(0) !== 0;
}

/** Read an ELF file's metadata. Mirrors `ElfObject` in symbolic-debuginfo. */
async function probeElf(reader: FileReader): Promise<DifObjectInfo | null> {
  const elf = await parseElf(reader);
  if (!elf) {
    return null;
  }
  const { c, header } = elf;
  const eType = c.u16(header, 16);
  const eMachine = c.u16(header, 18);
  const eFlags = c.u32(header, c.is64 ? 48 : 36);

  const text = findSection(elf, "text");
  const buildId = await findBuildId(elf);
  let debugId = NIL_DEBUG_ID;
  if (buildId) {
    debugId = elfDebugId(c, buildId);
  } else if (text) {
    // Without a build id, hash the first page of .text into 16 bytes.
    const page = await reader.read(text.offset, Math.min(text.size, PAGE_SIZE));
    if (page) {
      const hash = Buffer.alloc(16);
      for (let i = 0; i < page.length; i++) {
        hash[i % 16] = (hash[i % 16] ?? 0) ^ (page[i] ?? 0);
      }
      debugId = elfDebugId(c, hash);
    }
  }

  let arch = ELF_ARCHES[eMachine] ?? "unknown";
  if (eMachine === 8 || eMachine === 10) {
    // EM_MIPS and EM_MIPS_RS3_LE: the O64 and EABI64 ABI flags mean 64-bit.
    arch = (eFlags & (0x20_00 | 0x40_00)) !== 0 ? "mips64" : "mips";
  }

  // objcopy keeps e_type when it splits debug info into its own file, but drops
  // the interpreter (executables) or the code (libraries), which gives it away.
  let kind = ELF_KINDS[eType] ?? "other";
  if (
    (kind === "exe" && !elf.interpreter) ||
    (kind === "lib" && text === null)
  ) {
    kind = "dbg";
  }

  return {
    debugId,
    codeId: buildId && buildId.length > 0 ? buildId.toString("hex") : null,
    arch,
    fileFormat: "elf",
    kind,
    hasSymbols: elf.symbolCount > 0 || elf.dynamicSymbolCount > 0,
    hasDebugInfo: findSection(elf, "debug_info") !== null,
    hasUnwindInfo:
      (await hasUnwindSection(elf, "eh_frame")) ||
      (await hasUnwindSection(elf, "debug_frame")),
    hasSources: false,
  };
}
