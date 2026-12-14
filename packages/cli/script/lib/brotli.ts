import { brotliCompressSync, constants } from "node:zlib";

/**
 * Brotli at maximum quality, for files the CLI decompresses in memory at
 * runtime, such as the DIF parser WASM (see `src/lib/dif/index.ts`).
 */
export function brotliMax(bytes: Uint8Array): Buffer {
  return brotliCompressSync(bytes, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
      [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
    },
  });
}
