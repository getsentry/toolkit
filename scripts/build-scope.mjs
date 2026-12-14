/**
 * Selects what `build.yml` builds for a commit: the CLI, and which npm
 * libraries.
 *
 * A Craft workspace with its own `artifactProvider` is the CLI. Its build
 * covers its directory and its changelog's `includePaths`. The other
 * workspaces are npm libraries. A package builds when its files change or a
 * workspace package it depends on changes, as `scripts/ci-projects.mjs`
 * selects them for pull requests. A file outside every package, other than
 * under `docs/`, builds everything.
 *
 * Pushes compare against the previous head of the branch. A new branch, such
 * as a release branch, compares against the default branch. Other events, and
 * pushes whose previous head is gone, build everything.
 *
 * Writes `cli=true|false` and `libraries=<JSON array of paths>` to
 * `$GITHUB_OUTPUT`, or prints them when that is unset.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  changedFiles,
  discoverProjects,
  selectAffectedProjects,
} from "./ci-projects.mjs";

const NO_COMMIT = /^0+$/;

/**
 * @param {object} options
 * @param {Array<{ name: string, path: string, runtimeOptional: string }>} options.projects
 *   Workspace projects, from `discoverProjects`.
 * @param {string[] | null} options.changedFiles Changed paths, or null to
 *   build everything.
 * @param {Array<{ path: string, cli: boolean, includePaths: string[] }>} options.workspaces
 *   Craft workspaces.
 */
export function buildScope({ projects, changedFiles, workspaces }) {
  const affected = new Set(
    (changedFiles === null
      ? projects
      : selectAffectedProjects(projects, changedFiles, "pull_request")
    ).map((project) => project.path),
  );
  const cliWorkspaces = workspaces.filter((workspace) => workspace.cli);
  const cli = cliWorkspaces.some((workspace) =>
    [workspace.path, ...workspace.includePaths].some((path) =>
      affected.has(path),
    ),
  );
  if (cli) {
    // The CLI's npm tests install its workspace optional dependency, such as
    // @sentry/cli-sqlite-wasm, from the tarball built next to it.
    for (const workspace of cliWorkspaces) {
      const optional = projects.find(
        (project) => project.path === workspace.path,
      )?.runtimeOptional;
      const dependency = projects.find((project) => project.name === optional);
      if (dependency) {
        affected.add(dependency.path);
      }
    }
  }
  const libraries = workspaces
    .filter((workspace) => !workspace.cli && affected.has(workspace.path))
    .map((workspace) => workspace.path);
  return { cli, libraries };
}

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

function filesToBuild(root, env) {
  if (env.GITHUB_EVENT_NAME !== "push") {
    return null;
  }
  let base = env.BEFORE_SHA ?? "";
  if (NO_COMMIT.test(base)) {
    base = git(root, ["rev-parse", `origin/${env.DEFAULT_BRANCH}`]);
  } else {
    try {
      git(root, ["cat-file", "-e", `${base}^{commit}`]);
    } catch {
      return null;
    }
  }
  return changedFiles(root, base, env.GITHUB_SHA ?? "");
}

function craftJson(craft, args) {
  return JSON.parse(execFileSync(craft, args, { encoding: "utf8" }));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(import.meta.dirname, "..");
  const craft = process.env.CRAFT_BIN || "craft";
  const workspaces = craftJson(craft, ["workspace", "list"]).map((path) => {
    const config = craftJson(craft, ["config", "--workspace", path]);
    return {
      path,
      cli: config.artifactProvider !== undefined,
      includePaths: config.changelog?.includePaths ?? [],
    };
  });
  const { cli, libraries } = buildScope({
    projects: discoverProjects(root),
    changedFiles: filesToBuild(root, process.env),
    workspaces,
  });
  const output = `cli=${cli}\nlibraries=${JSON.stringify(libraries)}\n`;
  process.stdout.write(output);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, output);
  }
}
