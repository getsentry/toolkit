/**
 * Builds and packs the npm libraries that Craft releases into one directory.
 *
 * The libraries are the Craft workspaces without their own
 * `artifactProvider`: Craft's default provider reads their tarballs from the
 * artifact that `build.yml` uploads for the release commit. The CLI sets its
 * own provider and is packed by other steps. So publishing another library
 * needs only its `.craft.yml` entry.
 *
 * Usage: node scripts/pack-npm-libraries.mjs <destination>
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The workspaces that use the default artifact provider.
 *
 * @param {string[]} workspaces Concrete workspace paths, from
 *   `craft workspace list`.
 * @param {(workspace: string) => Record<string, unknown>} resolveConfig The
 *   workspace's resolved configuration, from `craft config --workspace`.
 */
export function libraryWorkspaces(workspaces, resolveConfig) {
  const libraries = workspaces.filter(
    (workspace) => resolveConfig(workspace).artifactProvider === undefined,
  );
  if (libraries.length === 0) {
    throw new Error("No Craft workspace uses the default artifact provider");
  }
  return libraries;
}

function craftJson(craft, args) {
  return JSON.parse(execFileSync(craft, args, { encoding: "utf8" }));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const destination = process.argv[2];
  if (!destination) {
    throw new Error("Usage: node scripts/pack-npm-libraries.mjs <destination>");
  }
  const craft = process.env.CRAFT_BIN || "craft";
  const libraries = libraryWorkspaces(
    craftJson(craft, ["workspace", "list"]),
    (workspace) => craftJson(craft, ["config", "--workspace", workspace]),
  );
  const pnpm = (filter, args) =>
    execFileSync(
      "pnpm",
      [
        ...libraries.flatMap((workspace) => ["--filter", filter(workspace)]),
        ...args,
      ],
      { stdio: "inherit" },
    );
  // Each library and the workspace packages it depends on.
  pnpm(
    (workspace) => `{./${workspace}}...`,
    ["-r", "--if-present", "run", "build"],
  );
  pnpm(
    (workspace) => `./${workspace}`,
    ["-r", "pack", "--pack-destination", resolve(destination)],
  );
}
