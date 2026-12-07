import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";
import { type BuildOptions, build, type Plugin } from "esbuild";
import pkg from "../package.json" with { type: "json" };
import {
  buildMainScript,
  chunkBuild,
  deleteSourcemaps,
  injectDebugIds,
  uploadChunkSourcemaps,
} from "./lib/chunk-build.js";
import {
  REQUIRE_ALIAS_FILTER,
  requireAliasPlugin,
} from "./lib/require-alias-plugin.js";
import { buildSplitBundle, removeBundleOutputs } from "./lib/split-bundle.js";
import { umdRequirePlugin } from "./lib/umd-require-plugin.js";
import { zodEnglishLocalesPlugin } from "./lib/zod-locales-plugin.js";
import { zodV3StubPlugin } from "./lib/zod-v3-stub-plugin.js";
import { buildCoreDeclarations, SDK_TYPES_PATH } from "./sdk-declarations.js";
import { textImportPlugin } from "./text-import-plugin.js";
import { logger } from "../src/lib/logger.js";

const VERSION = pkg.version;
/** Optional OAuth client ID override; unset uses the default in src/lib/oauth.ts. */
const SENTRY_CLIENT_ID = process.env["SENTRY_CLIENT_ID"];

logger.start(`Bundling sentry v${VERSION} for npm`);

const plugins: Plugin[] = [
  zodEnglishLocalesPlugin,
  zodV3StubPlugin,
  textImportPlugin,
  requireAliasPlugin,
  umdRequirePlugin,
];

if (process.env["SENTRY_AUTH_TOKEN"]) {
  logger.info("Sentry auth token found, source maps will be uploaded");
} else {
  logger.info(
    "No SENTRY_AUTH_TOKEN, debug IDs will be injected but source maps will not be uploaded",
  );
}

// Options shared by the split CLI and library build and the completion build.
const commonBuildOptions = {
  bundle: true,
  minify: true,
  treeShaking: true,
  // No banner — warning suppression lives in
  // dist/bin.cjs (CLI-only). The library must not suppress the host app's
  // warnings.
  sourcemap: true,
  platform: "node",
  // Target Node.js 18 — the published package's floor (engines.node).
  // Older Node.js uses the bundled WASM SQLite driver (node-sqlite3-wasm);
  // 22.15+ uses the native node:sqlite. Downlevels newer syntax accordingly.
  target: "node18",
  external: [
    "node:*",
    // The DIF loader resolves this .wasm at runtime (dev only); never bundle it.
    "@sentry/symbolic/symbolic_bg.wasm",
  ],
  plugins,
} satisfies BuildOptions;

// Defines shared by every build.
const commonDefine: Record<string, string> = {
  SENTRY_CLI_VERSION: JSON.stringify(VERSION),
  ...(SENTRY_CLIENT_ID && {
    SENTRY_CLIENT_ID_BUILD: JSON.stringify(SENTRY_CLIENT_ID),
  }),
  "process.env.NODE_ENV": JSON.stringify("production"),
  // Tree-shakes the SDK's runtime module hooks, which can't instrument a
  // bundle and would hook the host app in library mode.
  __SENTRY_CHANNEL_INJECTION__: "false",
  // `true` only in `dist/complete.cjs`: drops the lazy telemetry `require`
  // (and `@sentry/node`) from `src/lib/db/index.ts` there.
  SENTRY_CLI_COMPLETION_BUILD: "false",
};

/** Options of the CommonJS builds, which shim `import.meta.url`. */
const cjsBuildOptions = {
  ...commonBuildOptions,
  inject: ["./script/import-meta-url.js"],
  define: { ...commonDefine, "import.meta.url": "import_meta_url" },
} satisfies BuildOptions;

const DIST = "./dist";

await removeBundleOutputs(DIST);

// The CLI (`dist/cli.cjs`, which `dist/bin.cjs` runs) and the CommonJS
// library (`dist/index.cjs`) share their chunks, and every command is a
// chunk of its own, so a run loads only the code it uses.
const cjs = await buildSplitBundle({
  entryPoints: { cli: "./src/bin.ts", index: "./src/index.ts" },
  outdir: DIST,
  lazyRequireImporters: REQUIRE_ALIAS_FILTER,
  options: cjsBuildOptions,
});

// `sentry __complete` runs on every TAB press, so it gets a single small
// file that shares nothing with the CLI's chunks.
const COMPLETE_CJS = join(DIST, "complete.cjs");
await build({
  ...cjsBuildOptions,
  entryPoints: ["./src/complete-bin.ts"],
  format: "cjs",
  outfile: COMPLETE_CJS,
  define: { ...cjsBuildOptions.define, SENTRY_CLI_COMPLETION_BUILD: "true" },
});

const cjsFiles = [...cjs.files, COMPLETE_CJS];

// Always inject debug IDs (even without auth token); upload needs a token.
const injected = await injectDebugIds(cjsFiles);
logger.log(`  Debug IDs injected into ${injected.length} files`);
if (process.env["SENTRY_AUTH_TOKEN"] && injected.length > 0) {
  // Only delete .map files after a successful upload — preserving them on
  // failure allows retrying without a full rebuild.
  if (
    await uploadChunkSourcemaps(injected, { release: VERSION, urlPrefix: "~/" })
  ) {
    await deleteSourcemaps(injected);
  }
}

// The CLI bin: shebang, version check, warning suppression, then
// `src/chunk-main.ts`, which runs `cli.cjs` or `complete.cjs` with a code
// cache. Built after debug ID injection, because the build ID it embeds
// hashes the chunks' final content. Version floor must track `engines.node`
// in package.json.
const BIN_BANNER = `#!/usr/bin/env node
{let v=process.versions.node.split(".").map(Number);if(v[0]<18){console.error("Error: sentry requires Node.js 18 or later (found "+process.version+").\\n\\nEither upgrade Node.js, or install the standalone binary instead:\\n  curl -fsSL https://cli.sentry.dev/install | bash\\n");process.exit(1)}}
{let e=process.emit;process.emit=function(n,...a){return n==="warning"?!1:e.apply(this,[n,...a])}}`;
const BIN_CJS = join(DIST, "bin.cjs");
await buildMainScript({
  outfile: BIN_CJS,
  chunks: await chunkBuild(cjsFiles, {
    cli: basename(cjs.entries.cli),
    complete: basename(COMPLETE_CJS),
  }),
  target: commonBuildOptions.target,
  banner: BIN_BANNER,
});
await chmod(BIN_CJS, 0o755);

// Write TypeScript declarations for the library API.
// The SentrySDK type is read from sdk.generated.d.cts (produced by generate-sdk.ts), and
// SentryOptions from sdk-types.ts so the published type cannot drift from the source.
const CORE_DECLARATIONS = buildCoreDeclarations(
  await readFile(`./${SDK_TYPES_PATH}`, "utf-8"),
);

// Read pre-built SDK type declarations (generated by generate-sdk.ts)
const sdkTypes = await readFile("./src/sdk.generated.d.cts", "utf-8");

await writeFile("./dist/index.d.cts", `${CORE_DECLARATIONS}\n${sdkTypes}\n`);

// The ES module library re-exports the CommonJS one, so the package ships
// the library once. A default import of a CommonJS module is its whole
// `module.exports`, so `default` re-exports `createSentrySDK` by name, the
// default export of src/index.ts. The other names are the ones `index.cjs`
// exports, which Node detects from esbuild's `module.exports` annotation.
const libraryExports = Object.keys(
  createRequire(import.meta.url)(resolve(cjs.entries.index)),
).filter((name) => name !== "default");
const esmExports = [...libraryExports, "createSentrySDK as default"].join(", ");
await writeFile(
  join(DIST, "index.mjs"),
  `export { ${esmExports} } from "./index.cjs";\n`,
);
await writeFile(
  "./dist/index.d.mts",
  'export * from "./index.cjs";\nexport { createSentrySDK as default } from "./index.cjs";\n',
);

logger.log("  -> dist/bin.cjs (CLI main script)");
logger.log("  -> dist/index.mjs (ES module wrapper of dist/index.cjs)");
logger.log("  -> dist/index.d.cts + dist/index.d.mts (type declarations)");

// Ship the DIF parser WASM as a Brotli-compressed sibling of the bundle,
// under a third of its size. The runtime reads it (non-SEA path) via
// new URL("./vendor/symbolic_bg.wasm.br", import.meta.url), relative to the
// chunk in dist/, and decompresses it in memory (see src/lib/dif/index.ts).
await mkdir("./dist/vendor", { recursive: true });
const symbolicWasm = await readFile(
  // Resolve via module resolution rather than a fixed node_modules path:
  // in the pnpm workspace @sentry/symbolic may live in the isolated store.
  createRequire(import.meta.url).resolve("@sentry/symbolic/symbolic_bg.wasm"),
);
await writeFile(
  "./dist/vendor/symbolic_bg.wasm.br",
  brotliCompressSync(symbolicWasm, {
    params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: zlibConstants.BROTLI_MAX_QUALITY,
      [zlibConstants.BROTLI_PARAM_SIZE_HINT]: symbolicWasm.length,
    },
  }),
);
logger.log("  -> dist/vendor/symbolic_bg.wasm.br (DIF parser)");

// Ship the Spleen glyph subset next to the npm bundle. The formatter resolves
// it via new URL("./assets/spleen-8x16.bin", import.meta.url), relative to
// the chunk in dist/ (see src/lib/formatters/spleen-font.ts).
await mkdir("./dist/assets", { recursive: true });
await copyFile(
  "./src/lib/formatters/assets/spleen-8x16.bin",
  "./dist/assets/spleen-8x16.bin",
);
logger.log("  -> dist/assets/spleen-8x16.bin (dashboard font)");

// Ship the WASM SQLite driver's .wasm next to the bundle. The driver JS
// (node-sqlite3-wasm) is a chunk in dist/ (lazy-node-sqlite3-wasm.cjs), and its
// Emscripten glue locates the .wasm via `__dirname + "/node-sqlite3-wasm.wasm"`.
// Once bundled, `__dirname` is `dist/`, so the file must sit at
// dist/node-sqlite3-wasm.wasm. Only loaded on Node.js < 22.15 (see
// src/lib/db/sqlite.ts resolveDriver()); harmless dead weight on newer Node.
let sqliteWasmSrc: string;
try {
  sqliteWasmSrc = createRequire(import.meta.url).resolve(
    "node-sqlite3-wasm/dist/node-sqlite3-wasm.wasm",
  );
} catch {
  throw new Error(
    "Missing node-sqlite3-wasm WASM (node-sqlite3-wasm/dist/node-sqlite3-wasm.wasm). Run: pnpm install",
  );
}
if (!existsSync(sqliteWasmSrc)) {
  throw new Error(
    `Missing node-sqlite3-wasm WASM at ${sqliteWasmSrc}. Run: pnpm install`,
  );
}
await copyFile(sqliteWasmSrc, "./dist/node-sqlite3-wasm.wasm");
logger.log("  -> dist/node-sqlite3-wasm.wasm (WASM SQLite fallback)");

/** Total size of `files` in KB. */
async function sizeKb(files: readonly string[]): Promise<string> {
  const sizes = await Promise.all(
    files.map(async (file) => (await stat(file)).size),
  );
  return (sizes.reduce((a, b) => a + b, 0) / 1024).toFixed(1);
}

logger.log(
  `  -> dist/cli.cjs + dist/index.cjs: ${cjs.files.length} files (${await sizeKb(cjs.files)} KB)`,
);
logger.log(`  -> dist/complete.cjs (${await sizeKb([COMPLETE_CJS])} KB)`);
logger.success("Bundle complete!");
