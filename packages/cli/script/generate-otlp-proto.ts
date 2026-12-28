/**
 * Generate the OTLP Protobuf Decoders That `sentry local` Uses
 *
 * `sentry local` takes OTLP/HTTP traces and logs. Their bodies decode with
 * code generated from the official `opentelemetry-proto` files that
 * `vendor/opentelemetry-proto/` holds: the trace and logs collector requests
 * and the messages they use. `buf` compiles them and ts-proto writes one
 * TypeScript module per file: plain interfaces, a `decode` on
 * `@bufbuild/protobuf/wire`'s `BinaryReader`, and a `fromJSON`. It embeds no
 * descriptors, so the OTLP chunk stays small. Enums are `as const` objects,
 * and 64-bit integers are `bigint`.
 *
 * The vendored files are `opentelemetry-proto` v1.12.0, with its LICENSE. To
 * update them, copy the files of {@link OTLP_PROTO_FILES} from a newer
 * release and update the version here and in `THIRD_PARTY_LICENSES.md`.
 *
 * Usage:   pnpm ts script/generate.ts otlp-proto
 * Output:  src/generated/otlp/opentelemetry/proto/**\/*.ts
 */

import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROTO_DIR = join(PACKAGE_ROOT, "vendor", "opentelemetry-proto");
const OUT_DIR = join(PACKAGE_ROOT, "src", "generated", "otlp");

/** The `.proto` files, relative to {@link PROTO_DIR}, that become modules. */
export const OTLP_PROTO_FILES = [
  "opentelemetry/proto/common/v1/common.proto",
  "opentelemetry/proto/resource/v1/resource.proto",
  "opentelemetry/proto/trace/v1/trace.proto",
  "opentelemetry/proto/logs/v1/logs.proto",
  "opentelemetry/proto/collector/trace/v1/trace_service.proto",
  "opentelemetry/proto/collector/logs/v1/logs_service.proto",
] as const;

const require = createRequire(import.meta.url);

/** Where `buf`'s bin script is, to run it with this Node. */
function bufScript(): string {
  return join(
    dirname(require.resolve("@bufbuild/buf/package.json")),
    "bin",
    "buf",
  );
}

/** ts-proto's protoc plugin, to run it with this Node. */
function tsProtoPlugin(): string {
  return join(
    dirname(require.resolve("ts-proto/package.json")),
    "protoc-gen-ts_proto",
  );
}

/** Write `src/generated/otlp/`. */
export async function emit(): Promise<void> {
  rmSync(OUT_DIR, { recursive: true, force: true });
  const template = {
    version: "v2",
    plugins: [
      {
        local: [process.execPath, tsProtoPlugin()],
        out: OUT_DIR,
        opt: [
          "outputEncodeMethods=decode-only",
          "outputJsonMethods=from-only",
          "outputPartialMethods=false",
          "outputServices=false",
          "outputTypeRegistry=false",
          "exportCommonSymbols=false",
          "oneof=unions-value",
          "useOptionals=messages",
          "enumsAsLiterals=true",
          "forceLong=bigint",
          "importSuffix=.js",
        ],
      },
    ],
  };
  execFileSync(
    process.execPath,
    [
      bufScript(),
      "generate",
      PROTO_DIR,
      "--template",
      JSON.stringify(template),
    ],
    { stdio: "inherit" },
  );
}
