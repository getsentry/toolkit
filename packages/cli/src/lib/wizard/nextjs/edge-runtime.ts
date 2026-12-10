/**
 * Decides whether the Next.js wizard creates `sentry.edge.config`.
 *
 * Next.js 15 and older always get the edge config. On Next.js 16,
 * where `proxy.ts` replaces middleware and always runs on Node.js, the wizard
 * only creates it for the two common ways a project still runs on Edge:
 * - a `middleware` file, which still runs on the Edge runtime
 * - deploying to Cloudflare through OpenNext, which runs the SDK's edge build
 */

import path from "node:path";
import { findFile } from "../../fs-utils.js";
import type { PackageDotJson } from "../utils/package-json.js";
import { isNextJs16OrLater } from "./utils.js";

/** Whether to create `sentry.edge.config`, and why. */
export type EdgeConfigDecision = {
  create: boolean;
  reason: "nextjs-below-16" | "middleware" | "opennext" | "no-edge-runtime";
};

const MIDDLEWARE_EXTENSIONS = [".ts", ".js", ".mjs", ".mts"];
const OPENNEXT_PACKAGE = "@opennextjs/cloudflare";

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
  if (!isNextJs16OrLater(nextVersion)) {
    return { create: true, reason: "nextjs-below-16" };
  }
  if (await hasMiddlewareFile(cwd)) {
    return { create: true, reason: "middleware" };
  }
  if (usesOpenNextCloudflare(packageJson)) {
    return { create: true, reason: "opennext" };
  }
  return { create: false, reason: "no-edge-runtime" };
}

/** `middleware.(ts|js|mjs|mts)` in the project root or `src/`. */
async function hasMiddlewareFile(cwd: string): Promise<boolean> {
  const found = await Promise.all(
    [cwd, path.join(cwd, "src")].map((dir) =>
      findFile(path.join(dir, "middleware"), MIDDLEWARE_EXTENSIONS),
    ),
  );
  return found.some((file) => file !== undefined);
}

function usesOpenNextCloudflare(packageJson: PackageDotJson): boolean {
  return Boolean(
    packageJson.dependencies?.[OPENNEXT_PACKAGE] ||
    packageJson.devDependencies?.[OPENNEXT_PACKAGE],
  );
}
