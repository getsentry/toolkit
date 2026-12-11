/**
 * Decides whether the Next.js wizard creates `sentry.edge.config`.
 *
 * Next.js 15 and older always get the edge config. On Next.js 16,
 * where `proxy.ts` replaces middleware and always runs on Node.js, the wizard
 * only creates it when the project still runs code on Edge:
 * - a `middleware` file, which runs on the Edge runtime by default
 * - deploying to Cloudflare through OpenNext, which runs the SDK's edge build
 * - a route that sets the Edge runtime (deprecated by Next.js)
 */

import { stat } from "node:fs/promises";
import path from "node:path";
import { findFile } from "../../fs-utils.js";
import { collectGrep } from "../../scan/index.js";
import { debug } from "../utils/debug.js";
import {
  hasPackageInstalled,
  type PackageDotJson,
} from "../utils/package-json.js";
import { getMajorVersion } from "../utils/semver.js";

/** Whether to create `sentry.edge.config`, and why. */
export type EdgeConfigDecision = {
  create: boolean;
  reason:
    | "nextjs-below-16"
    | "middleware"
    | "opennext"
    | "edge-route"
    | "no-edge-runtime";
};

const MIDDLEWARE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx"];

const APP_ROUTER_DIRS = ["app", "src/app"];
const PAGES_ROUTER_DIRS = ["pages", "src/pages"];

// Only specific files can set the runtime, e.g. not components.
const APP_ROUTER_SEGMENT_FILES = [
  "page.*",
  "layout.*",
  "route.*",
  "template.*",
  "default.*",
  "opengraph-image.*",
  "twitter-image.*",
  "icon.*",
  "apple-icon.*",
  "sitemap.*",
];

const PAGES_ROUTER_FILES = ["*"];

const ROUTE_SOURCE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".mjs",
  ".mts",
]);

/**
 * The Edge runtime set on a route, in either form Next.js reads:
 * - App Router: `export const runtime = 'edge'`
 * - Pages Router: `export const config = { runtime: 'edge' }`
 *
 * The Pages Router also accepts `experimental-edge`, and pages that aren't
 * API routes must use it.
 *
 */
const EDGE_RUNTIME_REGEX =
  /(?:export\s+const\s+runtime\s*=|\bruntime\s*:)\s*['"`](?:experimental-)?edge['"`]/;

/**
 * Decides whether the wizard should create `sentry.edge.config`.
 *
 * @param nextVersion - Declared `next` version range from package.json
 * @param packageJson - The project's package.json
 * @param cwd - Project root
 */
export async function getEdgeConfigDecision(
  nextVersion: string | undefined,
  packageJson: PackageDotJson,
  cwd = process.cwd(),
): Promise<EdgeConfigDecision> {
  if ((getMajorVersion(nextVersion) ?? 0) < 16) {
    return { create: true, reason: "nextjs-below-16" };
  }
  if (await hasMiddlewareFile(cwd)) {
    return { create: true, reason: "middleware" };
  }
  if (hasPackageInstalled("@opennextjs/cloudflare", packageJson)) {
    return { create: true, reason: "opennext" };
  }
  if (await hasEdgeRoute(cwd)) {
    return { create: true, reason: "edge-route" };
  }
  return { create: false, reason: "no-edge-runtime" };
}

/** `middleware.(ts|tsx|js|jsx)` in the project root or `src/`. */
async function hasMiddlewareFile(cwd: string): Promise<boolean> {
  const found = await Promise.all(
    [cwd, path.join(cwd, "src")].map((dir) =>
      findFile(path.join(dir, "middleware"), MIDDLEWARE_EXTENSIONS),
    ),
  );
  return found.some((file) => file !== undefined);
}

async function hasEdgeRoute(cwd: string): Promise<boolean> {
  const [appDirs, pagesDirs] = await Promise.all([
    findDirectories(cwd, APP_ROUTER_DIRS),
    findDirectories(cwd, PAGES_ROUTER_DIRS),
  ]);
  const searches = [
    ...appDirs.map((dir) => ({ dir, include: APP_ROUTER_SEGMENT_FILES })),
    ...pagesDirs.map((dir) => ({ dir, include: PAGES_ROUTER_FILES })),
  ];

  const results = await Promise.all(
    searches.map(async ({ dir, include }) => {
      try {
        const { matches } = await collectGrep({
          cwd,
          path: dir,
          pattern: EDGE_RUNTIME_REGEX,
          include,
          extensions: ROUTE_SOURCE_EXTENSIONS,
          stopOnFirst: true,
        });
        return matches.length > 0;
      } catch (error) {
        // Fallback to creating the edge file
        debug(error);
        return true;
      }
    }),
  );
  return results.some(Boolean);
}

/** The entries of `dirs`, relative to `cwd`, that exist as directories. */
async function findDirectories(
  cwd: string,
  dirs: readonly string[],
): Promise<string[]> {
  const found = await Promise.all(
    dirs.map(async (dir) => {
      try {
        return (await stat(path.join(cwd, dir))).isDirectory() ? dir : null;
      } catch (error) {
        // Usually ENOENT: the project doesn't use this directory.
        debug(error);
        return null;
      }
    }),
  );
  return found.filter((dir): dir is string => dir !== null);
}
