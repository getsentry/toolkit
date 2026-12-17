/**
 * Check a macOS Binary's Layout Before It Ships
 *
 * When postject's SEA injection has to grow the Mach-O header, it moves every
 * section but can leave addresses pointing at the old layout (see
 * `patches/postject@1.0.0-alpha.6.patch`). Two of them stop the binary from
 * launching at all, so the build checks every darwin binary for them:
 *
 * - Thread-local storage. dyld builds each thread's copy from one template
 *   that runs from the start of the initialized section
 *   (`S_THREAD_LOCAL_REGULAR`, such as `__thread_data`) to the end of the
 *   zero-filled one (`S_THREAD_LOCAL_ZEROFILL`, such as `__thread_bss`). When
 *   the zero-filled section starts before the initialized one ends, dyld
 *   aborts: "unsupported thread-local, larger than 4GB".
 * - Static initializers. dyld calls every image offset in `__init_offsets`
 *   (`S_INIT_FUNC_OFFSETS`) at launch. Each must be the start of a function,
 *   which `LC_FUNCTION_STARTS` lists; a stale one crashes in dyld.
 */

const MH_MAGIC_64 = 0xfe_ed_fa_cf;
const LC_SEGMENT_64 = 0x19;
const LC_FUNCTION_STARTS = 0x26;
const S_THREAD_LOCAL_REGULAR = 0x11;
const S_THREAD_LOCAL_ZEROFILL = 0x12;
const S_INIT_FUNC_OFFSETS = 0x16;

type Section = {
  name: string;
  addr: bigint;
  size: bigint;
  fileOffset: number;
  type: number;
};

type Image = {
  view: DataView;
  sections: Section[];
  /** Image offsets of every function, from `LC_FUNCTION_STARTS`. */
  functionStarts: Set<number>;
};

/** Read a NUL-padded 16-byte Mach-O name. */
function readName(bytes: Uint8Array, offset: number): string {
  const raw = bytes.subarray(offset, offset + 16);
  const end = raw.indexOf(0);
  return Buffer.from(raw.subarray(0, end === -1 ? 16 : end)).toString("latin1");
}

/** Decode `LC_FUNCTION_STARTS`: ULEB128 deltas, ending at a zero delta. */
function readFunctionStarts(bytes: Uint8Array, start: number, size: number) {
  const starts = new Set<number>();
  let offset = 0;
  let delta = 0;
  let shift = 0;
  for (const byte of bytes.subarray(start, start + size)) {
    // oxlint-disable-next-line no-bitwise -- ULEB128 decoding
    delta += (byte & 0x7f) * 2 ** shift;
    shift += 7;
    // oxlint-disable-next-line no-bitwise -- ULEB128 continuation bit
    if (byte & 0x80) {
      continue;
    }
    if (delta === 0) {
      break;
    }
    offset += delta;
    starts.add(offset);
    delta = 0;
    shift = 0;
  }
  return starts;
}

/** The sections and function starts of a thin 64-bit little-endian Mach-O. */
function readImage(bytes: Uint8Array): Image {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== MH_MAGIC_64) {
    throw new Error("Not a 64-bit little-endian Mach-O binary");
  }
  const image: Image = { view, sections: [], functionStarts: new Set() };
  let cmdOffset = 32;
  for (let i = 0; i < view.getUint32(16, true); i += 1) {
    const cmd = view.getUint32(cmdOffset, true);
    if (cmd === LC_SEGMENT_64) {
      const segmentName = readName(bytes, cmdOffset + 8);
      for (let s = 0; s < view.getUint32(cmdOffset + 64, true); s += 1) {
        const offset = cmdOffset + 72 + s * 80;
        image.sections.push({
          name: `${segmentName},${readName(bytes, offset)}`,
          addr: view.getBigUint64(offset + 32, true),
          size: view.getBigUint64(offset + 40, true),
          fileOffset: view.getUint32(offset + 48, true),
          // oxlint-disable-next-line no-bitwise -- the low byte of flags is the section type
          type: view.getUint32(offset + 64, true) & 0xff,
        });
      }
    } else if (cmd === LC_FUNCTION_STARTS) {
      image.functionStarts = readFunctionStarts(
        bytes,
        view.getUint32(cmdOffset + 8, true),
        view.getUint32(cmdOffset + 12, true),
      );
    }
    cmdOffset += view.getUint32(cmdOffset + 4, true);
  }
  return image;
}

const hex = (value: bigint | number): string => `0x${value.toString(16)}`;

/** Throw when zero-filled thread-locals start before initialized ones end. */
function assertThreadLocals({ sections }: Image): void {
  const initialized = sections.filter((s) => s.type === S_THREAD_LOCAL_REGULAR);
  const zerofill = sections.filter((s) => s.type === S_THREAD_LOCAL_ZEROFILL);
  for (const data of initialized) {
    const dataEnd = data.addr + data.size;
    for (const bss of zerofill) {
      if (bss.addr < dataEnd) {
        throw new Error(
          `${bss.name} starts at ${hex(bss.addr)}, before ${data.name} ends at ${hex(dataEnd)}; dyld will refuse to launch this binary`,
        );
      }
    }
  }
}

/** Throw when a static initializer offset is not the start of a function. */
function assertInitializers({ view, sections, functionStarts }: Image): void {
  for (const section of sections) {
    if (section.type !== S_INIT_FUNC_OFFSETS) {
      continue;
    }
    for (let i = 0; i < Number(section.size); i += 4) {
      const target = view.getUint32(section.fileOffset + i, true);
      if (!functionStarts.has(target)) {
        throw new Error(
          `${section.name} entry ${i / 4} points at ${hex(target)}, which is not the start of a function; dyld will crash running it`,
        );
      }
    }
  }
}

/**
 * Throw when a Mach-O binary has a layout dyld can't launch: thread-locals
 * out of order, or static initializers that don't point at functions.
 */
export function assertMachOLayout(bytes: Uint8Array): void {
  const image = readImage(bytes);
  assertThreadLocals(image);
  assertInitializers(image);
}
