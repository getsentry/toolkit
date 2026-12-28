/** Which services of a Docker Compose project run the project's own code. */

import { statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { isMapping } from "./utils.js";

/** Container paths where images keep their data and config, not an app. */
const NO_APP_TARGET_RE =
  /^\/(?:bitnami|data|docker-entrypoint[^/]*|etc|var\/lib|var\/log|usr\/local\/etc)(?:\/|$)/;

/** A path in the project or a folder next to it, and in no hidden folder. */
const NEARBY_RE = /^(?:\.\.(?:[\\/]|$))?(?!\.)/;

/**
 * The host path of a volume that can hold the project's source: not a file,
 * and in no place for data or config. The folder can be missing, such as one
 * for a build. `docker compose config` makes the path absolute.
 */
function mountedSource(cwd: string, volume: unknown): string | undefined {
  // An option such as `ro` can follow the target.
  const [source = "", target = ""] = isMapping(volume)
    ? [volume["source"], volume["target"]].map((path) =>
        typeof path === "string" ? path : "",
      )
    : String(volume).split(/:(?![-?+])/);
  if (NO_APP_TARGET_RE.test(target)) return undefined;
  if (source.includes("$")) return source;
  const path = resolve(cwd, source);
  const fromCwd = relative(cwd, path);
  const isNearby =
    source.startsWith(".") ||
    (isAbsolute(source) && !isAbsolute(fromCwd) && NEARBY_RE.test(fromCwd));
  return isNearby && !statSync(path, { throwIfNoEntry: false })?.isFile()
    ? path
    : undefined;
}

/**
 * Where the source of a service is: the folder or URL it is built from, and
 * the folders it mounts. Empty when it is a ready-made image, such as a
 * database.
 */
export function composeSources(
  cwd: string,
  service: Record<string, unknown>,
): string[] {
  const { build, develop, volumes } = service;
  const context = isMapping(build) ? (build["context"] ?? ".") : build;
  const built = typeof context === "string" && context ? [context] : [];
  const mounted = [volumes ?? []]
    .flat()
    .flatMap((volume) => mountedSource(cwd, volume) ?? []);
  const sources = [...built, ...mounted];
  return sources.length === 0 && develop ? ["."] : sources;
}
