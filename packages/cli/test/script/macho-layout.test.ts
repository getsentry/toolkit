import { describe, expect, test } from "vitest";
import { assertMachOLayout } from "../../script/lib/macho-layout.js";

type FakeSection = {
  name: string;
  addr: bigint;
  size: bigint;
  type: number;
  /** Little-endian 32-bit words stored as the section's contents. */
  words?: number[];
};

/**
 * A minimal thin Mach-O: one `__DATA` segment holding `sections`, then an
 * `LC_FUNCTION_STARTS` listing `functionStarts` (each below 128, so every
 * ULEB128 delta is one byte).
 */
function machO(sections: FakeSection[], functionStarts: number[] = []) {
  const segmentSize = 72 + sections.length * 80;
  const commandsSize = segmentSize + 16;
  const contentStart = 32 + commandsSize;
  const words = sections.flatMap((s) => s.words ?? []);
  const startsOffset = contentStart + words.length * 4;
  const bytes = new Uint8Array(startsOffset + functionStarts.length + 1);
  const view = new DataView(bytes.buffer);
  const encoder = new TextEncoder();
  view.setUint32(0, 0xfe_ed_fa_cf, true);
  view.setUint32(16, 2, true);
  view.setUint32(20, commandsSize, true);
  view.setUint32(32, 0x19, true);
  view.setUint32(36, segmentSize, true);
  bytes.set(encoder.encode("__DATA"), 40);
  view.setUint32(32 + 64, sections.length, true);
  let content = contentStart;
  for (const [index, section] of sections.entries()) {
    const offset = 32 + 72 + index * 80;
    bytes.set(encoder.encode(section.name), offset);
    bytes.set(encoder.encode("__DATA"), offset + 16);
    view.setBigUint64(offset + 32, section.addr, true);
    view.setBigUint64(offset + 40, section.size, true);
    view.setUint32(offset + 48, content, true);
    view.setUint32(offset + 64, section.type, true);
    for (const word of section.words ?? []) {
      view.setUint32(content, word, true);
      content += 4;
    }
  }
  const startsCommand = 32 + segmentSize;
  view.setUint32(startsCommand, 0x26, true);
  view.setUint32(startsCommand + 4, 16, true);
  view.setUint32(startsCommand + 8, startsOffset, true);
  view.setUint32(startsCommand + 12, functionStarts.length + 1, true);
  let previous = 0;
  for (const [index, start] of functionStarts.entries()) {
    bytes[startsOffset + index] = start - previous;
    previous = start;
  }
  return bytes;
}

const threadData = (addr: bigint): FakeSection => ({
  name: "__thread_data",
  addr,
  size: 0x4n,
  type: 0x11,
});
const threadBss = (addr: bigint): FakeSection => ({
  name: "__thread_bss",
  addr,
  size: 0x1b0n,
  type: 0x12,
});
const initOffsets = (words: number[]): FakeSection => ({
  name: "__init_offsets",
  addr: 0x1_0000_1000n,
  size: BigInt(words.length * 4),
  type: 0x16,
  words,
});

describe("assertMachOLayout", () => {
  test("accepts thread-local zero-fill right after the initialized data", () => {
    // Layout of the Node v24.24.0 darwin-x64 binary.
    const bytes = machO([
      threadData(0x1_05c6_2ec8n),
      threadBss(0x1_05c6_2ed0n),
    ]);
    expect(() => assertMachOLayout(bytes)).not.toThrow();
  });

  test("rejects thread-local zero-fill left behind a shifted segment", () => {
    // Layout of the sentry 4.8.0 darwin-x64 binary: postject moved
    // __thread_data by 0x4000 but left __thread_bss where it was.
    const bytes = machO([
      threadData(0x1_05c6_6ec8n),
      threadBss(0x1_05c6_2ed0n),
    ]);
    expect(() => assertMachOLayout(bytes)).toThrow(
      "__DATA,__thread_bss starts at 0x105c62ed0, before __DATA,__thread_data ends at 0x105c66ecc",
    );
  });

  test("accepts initializers that point at function starts", () => {
    const bytes = machO([initOffsets([0x10, 0x30])], [0x10, 0x20, 0x30]);
    expect(() => assertMachOLayout(bytes)).not.toThrow();
  });

  test("rejects an initializer that points into the middle of a function", () => {
    // postject moved the code but not the offsets that point at it.
    const bytes = machO([initOffsets([0x10, 0x2c])], [0x10, 0x20, 0x30]);
    expect(() => assertMachOLayout(bytes)).toThrow(
      "__DATA,__init_offsets entry 1 points at 0x2c, which is not the start of a function",
    );
  });

  test("rejects a file that is not a 64-bit Mach-O", () => {
    expect(() => assertMachOLayout(new Uint8Array(64))).toThrow(
      "Not a 64-bit little-endian Mach-O binary",
    );
  });
});
