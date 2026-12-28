/**
 * Builds and packs npm libraries into one directory.
 *
 * Usage: LIBRARIES='["packages/http"]' node scripts/pack-npm-libraries.mjs <destination>
 *
 * `LIBRARIES` is the JSON list of workspace paths that
 * `scripts/build-scope.mjs` selects.
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const WORKSPACE_PATH = /^[a-z0-9-]+\/[a-z0-9.-]+$/;

const destination = process.argv[2];
const libraries = JSON.parse(process.env.LIBRARIES ?? "[]");
if (
  !destination ||
  !Array.isArray(libraries) ||
  libraries.length === 0 ||
  libraries.some((library) => !WORKSPACE_PATH.test(library))
) {
  throw new Error(
    "Usage: LIBRARIES='[\"packages/<name>\"]' node scripts/pack-npm-libraries.mjs <destination>",
  );
}
const pnpm = (filter, args) =>
  execFileSync(
    "pnpm",
    [...libraries.flatMap((library) => ["--filter", filter(library)]), ...args],
    { stdio: "inherit" },
  );
// Each library and the workspace packages it depends on.
pnpm((library) => `{./${library}}...`, ["-r", "--if-present", "run", "build"]);
pnpm(
  (library) => `./${library}`,
  ["-r", "pack", "--pack-destination", resolve(destination)],
);
