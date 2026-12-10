/**
 * Decides whether the Next.js wizard creates `sentry.edge.config`.
 *
 * Next.js 15 and older always get the edge config. On Next.js 16,
 * where `proxy.ts` replaces middleware and always runs on Node.js, the wizard
 * only creates it for the two common ways a project still runs on Edge:
 * - a `middleware` file, which runs on the Edge runtime by default
 * - deploying to Cloudflare through OpenNext, which runs the SDK's edge build
 */

import path from "node:path";
import { findFile } from "../../fs-utils.js";
import {
  hasPackageInstalled,
  type PackageDotJson,
} from "../utils/package-json.js";
import { getMajorVersion } from "../utils/semver.js";

/** Whether to create `sentry.edge.config`, and why. */
export type EdgeConfigDecision = {
  create: boolean;
  reason: "nextjs-below-16" | "middleware" | "opennext" | "no-edge-runtime";
};

const MIDDLEWARE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx"];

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
