/**
 * Build script for Sentry CLI
 *
 * Creates standalone executables for multiple platforms using Node SEA
 * binaries via fossilize.
 * Binaries are uploaded to GitHub Releases.
 *
 * Uses a two-step build to produce external sourcemaps for Sentry:
 * 1. Bundle TS → minified JS (esbuild): the CLI as code-split chunks, the
 *    shell-completion engine, and the main script that runs them
 *    (`src/chunk-main.ts`), the same as the npm package's `dist/bin.cjs`
 * 2. Compile JS → native SEA binary per platform (fossilize), with every
 *    chunk embedded as a SEA asset
 * 3. Upload the .map files to Sentry for server-side stack trace resolution
 *
 * Usage:
 *   pnpm run script/build.ts                        # Build for all platforms
 *   pnpm run script/build.ts --single               # Build for current platform only
 *   pnpm run script/build.ts --target darwin-x64    # Build for specific target (cross-compile)
 *
 * Output structure:
 *   dist-bin/
 *     sentry-darwin-arm64
 *     sentry-darwin-x64
 *     sentry-linux-arm64
 *     sentry-linux-x64
 *     sentry-linux-x64-musl
 *     sentry-linux-arm64-musl
 *     sentry-windows-arm64.exe
 *     sentry-windows-x64.exe
 *   dist-build/           (chunks and sourcemaps, embedded and uploaded)
 */

import { copyFileSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename } from "node:path";
import { buildCarExtract } from "./build-car-extract.js";
import { promisify } from "node:util";
import { constants as zlibConstants, gzip, zstdCompress } from "node:zlib";
import { type BuildOptions, build as esbuild } from "esbuild";
import { fossilize } from "fossilize";
import {
  buildMainScript,
  chunkBuild,
  type InjectedFile,
  injectDebugIds,
  uploadChunkSourcemaps,
} from "./lib/chunk-build.js";
import {
  REQUIRE_ALIAS_FILTER,
  requireAliasPlugin,
} from "./lib/require-alias-plugin.js";
import { brotliMax } from "./lib/brotli.js";
import { assertThreadLocalLayout } from "./lib/macho-thread-locals.js";
import { buildSplitBundle } from "./lib/split-bundle.js";
import { umdRequirePlugin } from "./lib/umd-require-plugin.js";
import { zodEnglishLocalesPlugin } from "./lib/zod-locales-plugin.js";
import { zodV3StubPlugin } from "./lib/zod-v3-stub-plugin.js";
import { textImportPlugin } from "./text-import-plugin.js";
import { logger } from "../src/lib/logger.js";

const gzipAsync = promisify(gzip);
const zstdCompressAsync = promisify(zstdCompress);

/**
 * zstd settings for release downloads: level 19 with a 128 MiB window. The
 * window spans (nearly) the whole binary, and 2^27 is the largest window
 * that the `zstd` CLI and `node:zlib` decode without extra flags.
 */
const ZSTD_PARAMS = {
  [zlibConstants.ZSTD_c_compressionLevel]: 19,
  [zlibConstants.ZSTD_c_windowLog]: 27,
};

const pkg = JSON.parse(await readFile("package.json", "utf-8"));
const VERSION: string = pkg.version;

/**
 * Node version for SEA binaries. fossilize resolves "24" to the newest 24.x
 * release that nodejs.org or the Node.js unofficial builds have for every
 * platform in the build, so a linux-arm64-musl build can embed an older
 * release than the others. CI builds each target on its own.
 *
 * Not "lts": Node 25 and later build Linux glibc binaries with clang and link
 * libatomic.so.1 dynamically, which slim Debian and Ubuntu images don't have
 * (https://github.com/nodejs/node/issues/60790). Move to a newer major once
 * its official Linux builds no longer need libatomic.
 */
const NODE_VERSION = "24";

/**
 * Optional OAuth client ID override baked into the binary. When unset, the
 * binary uses the committed sentry.io default in src/lib/oauth.ts.
 */
const SENTRY_CLIENT_ID = process.env["SENTRY_CLIENT_ID"];

/**
 * Build targets configuration. `libc: "musl"` marks a Linux build on Node's
 * musl archive; every other Linux build targets glibc.
 */
type BuildTarget = {
  os: "darwin" | "linux" | "win32";
  arch: "arm64" | "x64";
  libc?: "musl";
};

/**
 * Each target needs a Node.js build from nodejs.org or, for targets such as
 * linux-arm64-musl, the Node.js unofficial builds. Platforms with no target,
 * such as 32-bit x86 or armv7, use the npm package instead.
 */
const ALL_TARGETS: BuildTarget[] = [
  { os: "darwin", arch: "arm64" },
  { os: "darwin", arch: "x64" },
  { os: "linux", arch: "arm64" },
  { os: "linux", arch: "x64" },
  { os: "linux", arch: "x64", libc: "musl" },
  { os: "linux", arch: "arm64", libc: "musl" },
  { os: "win32", arch: "arm64" },
  { os: "win32", arch: "x64" },
];

/** `--target` name of a target, such as `linux-x64-musl` or `windows-x64`. */
function getTargetName(target: BuildTarget): string {
  const platformName = target.os === "win32" ? "windows" : target.os;
  const libcSuffix = target.libc ? `-${target.libc}` : "";
  return `${platformName}-${target.arch}${libcSuffix}`;
}

/** Get package name for a target (uses "windows" instead of "win32") */
function getPackageName(target: BuildTarget): string {
  return `sentry-${getTargetName(target)}`;
}

/**
 * Map our BuildTarget to fossilize's platform string, which names the Node
 * archive to download (`node-v<version>-<platform>`): "win" not "win32",
 * and a `-musl` suffix for musl builds.
 */
function getFossilizePlatform(target: BuildTarget): string {
  const os = target.os === "win32" ? "win" : target.os;
  const libcSuffix = target.libc ? `-${target.libc}` : "";
  return `${os}-${target.arch}${libcSuffix}`;
}

/**
 * The libc of this machine on Linux. Node's report names the glibc version
 * only when Node runs on glibc.
 */
function getHostLibc(): BuildTarget["libc"] {
  if (process.platform !== "linux") {
    return;
  }
  const report = process.report.getReport() as {
    header?: { glibcVersionRuntime?: string };
  };
  return report.header?.glibcVersionRuntime ? undefined : "musl";
}

/**
 * Read a boolean env var the way the fossilize CLI does: unset, empty, or
 * "false"/"f"/"n"/"no"/"off"/"0" is false, and any other value is true.
 */
function envFlag(value: string | undefined): boolean {
  return !["", "false", "f", "n", "no", "off", "0"].includes(
    (value ?? "").toLowerCase(),
  );
}

/** Intermediate build directory for esbuild output (separate from fossilize's output). */
const BUILD_DIR = "dist-build";

/**
 * The `sentry __complete` bundle. Like every chunk, it is embedded as a SEA
 * asset under its path, which is also its filename in stack traces and the
 * URL of its uploaded sourcemap.
 */
const COMPLETE_JS = `${BUILD_DIR}/complete.cjs`;

/** The SEA main script, which runs the chunks (`src/chunk-main.ts`). */
const SEA_MAIN_JS = `${BUILD_DIR}/sea-main.js`;

/**
 * esbuild options shared by the CLI and completion bundles.
 *
 * Uses esbuild instead of Bun's bundler to avoid Bun's identifier
 * minification bug (oven-sh/bun#14585 — name collisions in minified
 * output). esbuild's minifier is more mature and produces correct
 * identifier mangling plus rich sourcemaps (27k+ names vs Bun's
 * empty names array).
 */
const BUNDLE_OPTIONS = {
  platform: "node",
  // Target Node 24 LTS. Downlevels `using` declarations (not
  // supported in CJS). Node SEA runs embedded JS as CJS.
  target: "node24",
  treeShaking: true,
  external: [
    // The DIF loader resolves this .wasm at runtime (dev only); never bundle it.
    "@sentry/symbolic/symbolic_bg.wasm",
    // WASM SQLite fallback for Node.js < 22.15. The SEA binary always
    // embeds a modern LTS Node.js (>= 22.15) and uses the native
    // node:sqlite driver, so this fallback branch is dead code here —
    // see src/lib/db/sqlite.ts resolveDriver().
    "@sentry/cli-sqlite-wasm",
  ],
  minify: true,
  sourcemap: true,
  // CJS format needs import.meta.url shimmed via inject + define.
  inject: ["./script/import-meta-url.js"],
  define: {
    "import.meta.url": "import_meta_url",
    SENTRY_CLI_VERSION: JSON.stringify(VERSION),
    ...(SENTRY_CLIENT_ID && {
      SENTRY_CLIENT_ID_BUILD: JSON.stringify(SENTRY_CLIENT_ID),
    }),
    "process.env.NODE_ENV": JSON.stringify("production"),
    // Tree-shakes the SDK's runtime module hooks, which can't instrument a
    // bundle and would hook the host app in library mode.
    __SENTRY_CHANNEL_INJECTION__: "false",
    // The SEA main script runs `__complete` from `complete.cjs`, so
    // `src/bin.ts` drops its own completion branch.
    SENTRY_CLI_SEPARATE_COMPLETION: "true",
  },
  plugins: [
    textImportPlugin,
    zodEnglishLocalesPlugin,
    zodV3StubPlugin,
    // `_require()` → `require()`, so esbuild bundles the lazy requires
    requireAliasPlugin,
    // `function (require, …)` UMD factories (simple-plist) → bundled requires
    umdRequirePlugin,
  ],
} satisfies BuildOptions;

/** Total size of `files`, in MB. */
async function sizeMb(files: readonly string[]): Promise<string> {
  const sizes = await Promise.all(
    files.map(async (file) => (await stat(file)).size),
  );
  return (sizes.reduce((a, b) => a + b, 0) / 1024 / 1024).toFixed(2);
}

/** The JavaScript files that step 1 writes, all embedded as SEA assets. */
type Bundle = {
  /** Every chunk, including {@link COMPLETE_JS}. */
  readonly files: readonly string[];
  /** The CLI's entry chunk (`src/bin.ts`). */
  readonly cli: string;
};

/**
 * Step 1: Bundle TypeScript sources into minified JS files with esbuild:
 * the CLI (`src/bin.ts`) as code-split chunks, the same way as the npm
 * package (`script/lib/split-bundle.ts`), and the shell-completion engine
 * (`src/complete-bin.ts`) as one file. Each has a sourcemap, which is
 * uploaded to Sentry and never shipped. The main script that runs them is
 * bundled after debug ID injection, because it embeds a hash of every chunk
 * (see {@link bundleSeaMain}).
 *
 * This runs once and is shared by all compile targets.
 */
async function bundleJs(): Promise<Bundle | undefined> {
  logger.start("Step 1: Bundling TypeScript → JS + sourcemaps...");

  try {
    const cli = await buildSplitBundle({
      entryPoints: { cli: "./src/bin.ts" },
      outdir: BUILD_DIR,
      lazyRequireImporters: REQUIRE_ALIAS_FILTER,
      options: BUNDLE_OPTIONS,
    });
    // Completion runs with telemetry off: `SENTRY_CLI_COMPLETION_BUILD`
    // drops the lazy telemetry `require` (and `@sentry/node`) from
    // `src/lib/db/index.ts`.
    await esbuild({
      ...BUNDLE_OPTIONS,
      entryPoints: ["./src/complete-bin.ts"],
      bundle: true,
      format: "cjs",
      outfile: COMPLETE_JS,
      define: { ...BUNDLE_OPTIONS.define, SENTRY_CLI_COMPLETION_BUILD: "true" },
    });

    logger.log(
      `  -> ${BUILD_DIR}/${basename(cli.entries.cli)}: ${cli.files.length} chunks (${await sizeMb(cli.files)} MB)`,
    );
    logger.log(`  -> ${COMPLETE_JS} (${await sizeMb([COMPLETE_JS])} MB)`);
    return { files: [...cli.files, COMPLETE_JS], cli: cli.entries.cli };
  } catch (error) {
    logger.error("Failed to bundle JS:", error);
    return;
  }
}

/**
 * Bundle the SEA main script (`src/chunk-main.ts`), which reads the chunks
 * back with `node:sea.getAsset()`. It runs after debug ID injection, so the
 * build ID it embeds hashes the chunks' final bytes: the ID names the
 * directory of their code caches, and V8 would otherwise accept a cache from
 * another build whose source has the same length.
 */
async function bundleSeaMain(bundle: Bundle): Promise<boolean> {
  try {
    await buildMainScript({
      outfile: SEA_MAIN_JS,
      chunks: await chunkBuild(bundle.files, {
        cli: basename(bundle.cli),
        complete: basename(COMPLETE_JS),
      }),
      assetDir: BUILD_DIR,
      target: BUNDLE_OPTIONS.target,
    });
    logger.log(`  -> ${SEA_MAIN_JS} (SEA main script)`);
    return true;
  } catch (error) {
    logger.error("Failed to bundle the SEA main script:", error);
    return false;
  }
}

/**
 * Upload the sourcemaps to Sentry. Runs after compilation. Each chunk's
 * URL is its SEA asset key, the filename of its stack frames.
 */
async function uploadSourcemapsToSentry(
  injected: readonly InjectedFile[],
): Promise<void> {
  if (injected.length === 0) {
    return;
  }
  if (!process.env["SENTRY_AUTH_TOKEN"]) {
    logger.info("No SENTRY_AUTH_TOKEN, skipping sourcemap upload");
    return;
  }
  await uploadChunkSourcemaps(injected, {
    release: VERSION,
    urlPrefix: `~/${BUILD_DIR}/`,
  });
}

/**
 * Step 2: Compile the pre-bundled JS into Node SEA binaries for all targets
 * using fossilize. Runs a single fossilize invocation for all platforms
 * (fossilize parallelizes internally), then post-processes each binary.
 */
async function compileAllTargets(
  targets: BuildTarget[],
  bundle: Bundle,
): Promise<{ successes: number; failures: number }> {
  const platforms = targets.map((t) => getFossilizePlatform(t));

  // The SEA main script (SEA_MAIN_JS) reads the chunks back with
  // node:sea.getAsset() under the same keys.
  const assets = [...bundle.files];

  // Embed the DIF parser WASM (from @sentry/symbolic) as a Brotli-compressed
  // SEA asset, the same file the npm package ships. The runtime loads it via
  // node:sea.getRawAsset(DIF_WASM_ASSET_KEY) and decompresses it in memory —
  // the asset key MUST equal this path string (see src/lib/dif/index.ts).
  //
  // Resolve via Node module resolution rather than a hardcoded
  // node_modules path: in the pnpm workspace @sentry/symbolic may live in the
  // isolated store (linked under this package's node_modules) rather than at a
  // fixed literal path, so module resolution is the reliable way to find it.
  let DIF_WASM_SRC: string;
  try {
    DIF_WASM_SRC = createRequire(import.meta.url).resolve(
      "@sentry/symbolic/symbolic_bg.wasm",
    );
  } catch {
    throw new Error(
      "Missing @sentry/symbolic WASM (@sentry/symbolic/symbolic_bg.wasm). Run: pnpm install",
    );
  }
  if (!existsSync(DIF_WASM_SRC)) {
    throw new Error(
      `Missing @sentry/symbolic WASM at ${DIF_WASM_SRC}. Run: pnpm install`,
    );
  }
  const DIF_WASM = `${BUILD_DIR}/symbolic_bg.wasm.br`;
  await writeFile(DIF_WASM, brotliMax(await readFile(DIF_WASM_SRC)));
  assets.push(DIF_WASM);

  // Embed the Spleen dashboard glyph subset. The asset key matches the path
  // requested through node:sea in src/lib/formatters/spleen-font.ts.
  const SPLEEN_FONT_SRC = "src/lib/formatters/assets/spleen-8x16.bin";
  if (!existsSync(SPLEEN_FONT_SRC)) {
    throw new Error(
      `Missing Spleen dashboard font asset at ${SPLEEN_FONT_SRC}`,
    );
  }
  const SPLEEN_FONT = `${BUILD_DIR}/spleen-8x16.bin`;
  copyFileSync(SPLEEN_FONT_SRC, SPLEEN_FONT);
  assets.push(SPLEEN_FONT);

  if (
    targets.some((target) => target.os === "darwin" && target.arch === "arm64")
  ) {
    // Always build and embed the decoder for darwin-arm64. Its asset path must
    // match CAR_EXTRACT_ASSET_KEY in src/lib/build/asset-catalog-extract.ts.
    const CAR_EXTRACT = `${BUILD_DIR}/car-extract`;
    copyFileSync(buildCarExtract(), CAR_EXTRACT);
    assets.push(CAR_EXTRACT);
  }

  logger.start(
    `Step 2: Compiling ${platforms.length} target(s) (Node SEA via fossilize)...`,
  );

  // Call fossilize's API rather than its CLI: the build embeds hundreds of
  // chunks, and one `--assets` argument per chunk overflows the Windows
  // command line ("The command line is too long."). The env-backed options
  // keep the defaults that the fossilize CLI reads from FOSSILIZE_*.
  try {
    await fossilize(
      {
        nodeVersion: NODE_VERSION,
        platforms,
        assets,
        outDir: "dist-bin",
        outputName: "sentry",
        cacheDir: process.env["FOSSILIZE_CACHE_DIR"] ?? ".node-cache",
        concurrencyLimit: Number(
          process.env["FOSSILIZE_CONCURRENCY_LIMIT"] ?? "3",
        ),
        noBundle: true,
        holePunch: true,
        // Make the binary ignore NODE_OPTIONS so user V8 flags (e.g.
        // `NODE_OPTIONS=--max-old-space-size=8192`) don't change V8's
        // flag-hash and reject the code caches ("Code cache data
        // rejected"), the embedded one and the ones `src/lib/chunk-loader.ts`
        // writes. process.env is untouched, so child processes still
        // inherit the user's NODE_OPTIONS.
        ignoreNodeOptions: true,
        sign: envFlag(process.env["FOSSILIZE_SIGN"]),
      },
      SEA_MAIN_JS,
    );
  } catch (error) {
    logger.error("Fossilize compilation failed:", error);
    return { successes: 0, failures: targets.length };
  }

  // Post-process each target: rename Windows binary, gzip
  let successes = 0;
  let failures = 0;
  for (const target of targets) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- each target compresses a full binary; one at a time keeps memory bounded
      await postProcessTarget(target);
      successes += 1;
    } catch (error) {
      logger.error(`Post-processing ${getPackageName(target)} failed:`, error);
      failures += 1;
    }
  }
  return { successes, failures };
}

/**
 * Post-process a single compiled binary: rename from fossilize's output
 * naming to our expected naming, and optionally gzip.
 *
 * Fossilize outputs `sentry-{os}-{arch}[.exe]` where os is "win" for Windows.
 * We rename "win" → "windows" to match our release naming convention.
 *
 * Note: ICU hole-punch now runs inside fossilize (`holePunch`) before
 * code signing, so it's no longer done here.
 */
async function postProcessTarget(target: BuildTarget): Promise<void> {
  const packageName = getPackageName(target);
  const extension = target.os === "win32" ? ".exe" : "";
  const outfile = `dist-bin/${packageName}${extension}`;

  // Fossilize uses "win" not "windows" — rename if needed
  const fossilizeName = `dist-bin/sentry-${getFossilizePlatform(target)}${extension}`;
  if (fossilizeName !== outfile && existsSync(fossilizeName)) {
    renameSync(fossilizeName, outfile);
  }

  if (!existsSync(outfile)) {
    throw new Error(`Expected output not found: ${outfile}`);
  }

  logger.log(`  -> ${outfile}`);

  if (target.os === "darwin") {
    assertThreadLocalLayout(await readFile(outfile));
  }

  // On main and release branches (RELEASE_BUILD=1), create compressed copies
  // for downloads. `.gz` serves GHCR nightlies, the CDN, Homebrew, and hosts
  // without zstd; `.zst` is ~28% smaller and preferred by `install` and
  // `cli upgrade`.
  if (process.env["RELEASE_BUILD"]) {
    const binary = await readFile(outfile);
    const [gz, zst] = await Promise.all([
      gzipAsync(binary, { level: 6 }),
      zstdCompressAsync(binary, { params: ZSTD_PARAMS }),
    ]);
    await Promise.all(
      (
        [
          [".gz", gz],
          [".zst", zst],
        ] as const
      ).map(async ([ext, compressed]) => {
        await writeFile(`${outfile}${ext}`, compressed);
        const ratio = (
          (1 - compressed.byteLength / binary.byteLength) *
          100
        ).toFixed(0);
        logger.log(`  -> ${outfile}${ext} (${ratio}% smaller)`);
      }),
    );
  }
}

/**
 * Parse target string (e.g., "darwin-x64", "linux-x64-musl") into
 * BuildTarget. "win32-" is accepted as an alias for "windows-".
 */
function parseTarget(targetStr: string): BuildTarget | null {
  const normalized = targetStr.replace(/^win32-/, "windows-");
  const target = ALL_TARGETS.find((t) => getTargetName(t) === normalized);
  return target ?? null;
}

/** Main build function */
async function build(): Promise<void> {
  const args = process.argv.slice(2);
  const singleBuild = args.includes("--single");
  const targetIndex = args.indexOf("--target");
  const targetArg = targetIndex !== -1 ? args[targetIndex + 1] : null;

  logger.info(`Sentry CLI Build v${VERSION}`);

  // Determine targets
  let targets: BuildTarget[];

  if (targetArg) {
    // Explicit target specified (for cross-compilation)
    const target = parseTarget(targetArg);
    if (!target) {
      logger.error(
        `Invalid target: ${targetArg}\nValid targets: ${ALL_TARGETS.map(getTargetName).join(", ")}`,
      );
      process.exit(1);
    }
    targets = [target];
    logger.info(`Building for target: ${getPackageName(target)}`);
  } else if (singleBuild) {
    const hostLibc = getHostLibc();
    const currentTarget = ALL_TARGETS.find(
      (t) =>
        t.os === process.platform &&
        t.arch === process.arch &&
        t.libc === hostLibc,
    );
    if (!currentTarget) {
      logger.error(
        `Unsupported platform: ${process.platform}-${process.arch}${hostLibc ? `-${hostLibc}` : ""}`,
      );
      process.exit(1);
    }
    targets = [currentTarget];
    logger.info(
      `Building for current platform: ${getPackageName(currentTarget)}`,
    );
  } else {
    targets = ALL_TARGETS;
    logger.info(`Building for ${targets.length} targets`);
  }

  // Clean and recreate output directory (esbuild requires it to exist).
  // Chunk names hash their content, so the last build's would stay around.
  await rm("dist-bin", { recursive: true, force: true });
  await rm(BUILD_DIR, { recursive: true, force: true });
  mkdirSync("dist-bin", { recursive: true });

  // Step 1: Bundle TS → JS + sourcemaps (shared by all targets)
  const bundle = await bundleJs();
  if (!bundle) {
    process.exit(1);
  }

  // Inject debug IDs into the chunks and sourcemaps (non-fatal on failure).
  logger.start("Injecting debug IDs...");
  const injected = await injectDebugIds(bundle.files);
  logger.log(`  -> Debug IDs injected into ${injected.length} files`);

  if (!(await bundleSeaMain(bundle))) {
    process.exit(1);
  }

  // Step 2: Compile JS → native SEA binary for all targets at once
  const { successes: successCount, failures: failCount } =
    await compileAllTargets(targets, bundle);

  // Step 3: Upload the sourcemaps to Sentry (after compilation)
  await uploadSourcemapsToSentry(injected);

  // Clean up intermediate build directory (only the binaries are artifacts).
  // await rm(BUILD_DIR, { recursive: true, force: true });

  // Summary
  const summary = `Build complete: ${successCount} succeeded, ${failCount} failed`;
  if (failCount > 0) {
    logger.error(summary);
    process.exit(1);
  }
  logger.success(summary);
}

await build();
