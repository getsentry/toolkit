import { describe, expect, test } from "vitest";
import { assertThreadLocalLayout } from "../../script/lib/macho-thread-locals.js";

type FakeSection = { name: string; addr: bigint; size: bigint; type: number };

/** A minimal thin Mach-O with one `__DATA` segment holding `sections`. */
function machO(sections: FakeSection[]): Uint8Array {
  const cmdsize = 72 + sections.length * 80;
  const bytes = new Uint8Array(32 + cmdsize);
  const view = new DataView(bytes.buffer);
  const encoder = new TextEncoder();
  view.setUint32(0, 0xfe_ed_fa_cf, true);
  view.setUint32(16, 1, true);
  view.setUint32(20, cmdsize, true);
  view.setUint32(32, 0x19, true);
  view.setUint32(36, cmdsize, true);
  bytes.set(encoder.encode("__DATA"), 40);
  view.setUint32(32 + 64, sections.length, true);
  for (const [index, section] of sections.entries()) {
    const offset = 32 + 72 + index * 80;
    bytes.set(encoder.encode(section.name), offset);
    bytes.set(encoder.encode("__DATA"), offset + 16);
    view.setBigUint64(offset + 32, section.addr, true);
    view.setBigUint64(offset + 40, section.size, true);
    view.setUint32(offset + 64, section.type, true);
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

describe("assertThreadLocalLayout", () => {
  test("accepts thread-local zero-fill right after the initialized data", () => {
    // Layout of the Node v24.24.0 darwin-x64 binary.
    const bytes = machO([
      threadData(0x1_05c6_2ec8n),
      threadBss(0x1_05c6_2ed0n),
    ]);
    expect(() => assertThreadLocalLayout(bytes)).not.toThrow();
  });

  test("rejects thread-local zero-fill left behind a shifted segment", () => {
    // Layout of the sentry 4.8.0 darwin-x64 binary: postject moved
    // __thread_data by 0x4000 but left __thread_bss where it was.
    const bytes = machO([
      threadData(0x1_05c6_6ec8n),
      threadBss(0x1_05c6_2ed0n),
    ]);
    expect(() => assertThreadLocalLayout(bytes)).toThrow(
      "__DATA,__thread_bss starts at 0x105c62ed0, before __DATA,__thread_data ends at 0x105c66ecc",
    );
  });

  test("rejects a file that is not a 64-bit Mach-O", () => {
    expect(() => assertThreadLocalLayout(new Uint8Array(64))).toThrow(
      "Not a 64-bit little-endian Mach-O binary",
    );
  });
});
