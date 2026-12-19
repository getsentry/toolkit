/**
 * Generate the OTLP Protobuf Messages That `sentry local` Decodes
 *
 * `sentry local` takes OTLP/HTTP traces and logs. Their protobuf and JSON
 * bodies decode with `@bufbuild/protobuf` through messages generated from the
 * official `opentelemetry-proto` files that `vendor/opentelemetry-proto/`
 * holds: the trace and logs collector requests and the messages they use.
 * `buf` compiles them and `protoc-gen-es` writes one TypeScript module per
 * file, with erasable syntax (no `enum`).
 *
 * The vendored files are `opentelemetry-proto` v1.12.0, with its LICENSE. To
 * update them, copy the files of {@link OTLP_PROTO_FILES} from a newer
 * release and update the version here and in `THIRD_PARTY_LICENSES.md`.
 *
 * Usage:   pnpm ts script/generate.ts otlp-proto
 * Output:  src/generated/otlp/opentelemetry/proto/**\/*_pb.ts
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

/** Where a package's bin script is, to run it with this Node. */
function binScript(name: string, bin: string): string {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve(`${name}/package.json`)), "bin", bin);
}

/** Write `src/generated/otlp/`. */
export async function emit(): Promise<void> {
  rmSync(OUT_DIR, { recursive: true, force: true });
  const template = {
    version: "v2",
    plugins: [
      {
        local: [
          process.execPath,
          binScript("@bufbuild/protoc-gen-es", "protoc-gen-es"),
        ],
        out: OUT_DIR,
        opt: ["target=ts", "import_extension=js", "erasable_syntax=true"],
      },
    ],
  };
  execFileSync(
    process.execPath,
    [
      binScript("@bufbuild/buf", "buf"),
      "generate",
      PROTO_DIR,
      "--template",
      JSON.stringify(template),
    ],
    { stdio: "inherit" },
  );
}
