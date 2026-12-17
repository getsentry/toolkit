/**
 * Check a macOS Binary's Thread-Local Sections
 *
 * dyld builds each thread's thread-local storage from one template that runs
 * from the start of the initialized section (`S_THREAD_LOCAL_REGULAR`, such
 * as `__thread_data`) to the end of the zero-filled one
 * (`S_THREAD_LOCAL_ZEROFILL`, such as `__thread_bss`). When the zero-filled
 * section starts before the initialized one ends, that range is negative and
 * dyld refuses to launch the binary: "unsupported thread-local, larger than
 * 4GB". postject's SEA injection left darwin-x64 binaries like this when it
 * had to grow the header (see `patches/postject@1.0.0-alpha.6.patch`), so the
 * build checks every darwin binary it produces.
 */

const MH_MAGIC_64 = 0xfe_ed_fa_cf;
const LC_SEGMENT_64 = 0x19;
const S_THREAD_LOCAL_REGULAR = 0x11;
const S_THREAD_LOCAL_ZEROFILL = 0x12;

type Section = { name: string; addr: bigint; size: bigint; type: number };

/** Read a NUL-padded 16-byte Mach-O name. */
function readName(bytes: Uint8Array, offset: number): string {
  const raw = bytes.subarray(offset, offset + 16);
  const end = raw.indexOf(0);
  return Buffer.from(raw.subarray(0, end === -1 ? 16 : end)).toString("latin1");
}

/** Every section of a thin 64-bit little-endian Mach-O binary. */
function readSections(bytes: Uint8Array): Section[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== MH_MAGIC_64) {
    throw new Error("Not a 64-bit little-endian Mach-O binary");
  }
  const sections: Section[] = [];
  let cmdOffset = 32;
  for (let i = 0; i < view.getUint32(16, true); i += 1) {
    if (view.getUint32(cmdOffset, true) === LC_SEGMENT_64) {
      const segmentName = readName(bytes, cmdOffset + 8);
      for (let s = 0; s < view.getUint32(cmdOffset + 64, true); s += 1) {
        const offset = cmdOffset + 72 + s * 80;
        sections.push({
          name: `${segmentName},${readName(bytes, offset)}`,
          addr: view.getBigUint64(offset + 32, true),
          size: view.getBigUint64(offset + 40, true),
          // oxlint-disable-next-line no-bitwise -- the low byte of flags is the section type
          type: view.getUint32(offset + 64, true) & 0xff,
        });
      }
    }
    cmdOffset += view.getUint32(cmdOffset + 4, true);
  }
  return sections;
}

const hex = (value: bigint): string => `0x${value.toString(16)}`;

/**
 * Throw when a Mach-O binary's zero-filled thread-local sections start before
 * its initialized ones end, which dyld rejects at launch.
 */
export function assertThreadLocalLayout(bytes: Uint8Array): void {
  const sections = readSections(bytes);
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
