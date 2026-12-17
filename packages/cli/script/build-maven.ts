/**
 * Build the Maven Central bundle from the gzip-compressed binaries.
 *
 * Usage (from packages/cli, with every target's dist-bin/sentry-<target>[.exe].gz):
 *   pnpm run ts script/build-maven.ts
 *
 * Writes dist-maven/maven-sentry-cli.zip. See script/lib/maven-bundle.ts.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import {
  buildMavenBundle,
  gzipBinaryName,
  MAVEN_BUNDLE_NAME,
  MAVEN_CLASSIFIERS,
} from "./lib/maven-bundle.js";
import { logger } from "../src/lib/logger.js";

const OUT_DIR = "dist-maven";

const binaries = Object.fromEntries(
  await Promise.all(
    Object.keys(MAVEN_CLASSIFIERS).map(
      async (target) =>
        [
          target,
          await readFile(join("dist-bin", gzipBinaryName(target))),
        ] as const,
    ),
  ),
);
const bundle = buildMavenBundle({ version: pkg.version, binaries });
const out = join(OUT_DIR, `${MAVEN_BUNDLE_NAME}.zip`);
await mkdir(OUT_DIR, { recursive: true });
await writeFile(out, bundle);
logger.success(`Built ${out}`);
