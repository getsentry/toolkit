/**
 * Splits the workspaces that `getsentry/craft/affected-workspaces` lists into
 * what `build.yml` builds: the CLI, and which npm libraries.
 *
 * The Craft workspace with its own `artifactProvider` is the CLI. The other
 * workspaces are npm libraries. The CLI's npm tests install its workspace
 * optional dependency, @sentry/cli-sqlite-wasm, from the tarball built next to
 * it, so that library builds whenever the CLI does.
 *
 * Reads the affected workspaces as a JSON array from `WORKSPACES`. Writes
 * `cli=true|false` and `libraries=<JSON array of paths>` to `$GITHUB_OUTPUT`,
 * or prints them when that is unset.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { discoverProjects } from "./ci-projects.mjs";

/**
 * @param {object} options
 * @param {string[]} options.affected Affected Craft workspace paths.
 * @param {string} options.cliPath Path of the CLI's Craft workspace.
 * @param {Array<{ name: string, path: string, runtimeOptional: string }>} options.projects
 *   Workspace projects, from `discoverProjects`.
 */
export function buildScope({ affected, cliPath, projects }) {
  const cli = affected.includes(cliPath);
  const libraries = new Set(affected.filter((path) => path !== cliPath));
  if (cli) {
    const optional = projects.find(
      (project) => project.path === cliPath,
    )?.runtimeOptional;
    const dependency = projects.find((project) => project.name === optional);
    if (dependency) {
      libraries.add(dependency.path);
    }
  }
  return { cli, libraries: [...libraries].sort() };
}

function craftJson(args) {
  return JSON.parse(execFileSync("craft", args, { encoding: "utf8" }));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(import.meta.dirname, "..");
  const cliPath = craftJson(["workspace", "list"]).find(
    (path) =>
      craftJson(["config", "--workspace", path]).artifactProvider !== undefined,
  );
  const { cli, libraries } = buildScope({
    affected: JSON.parse(process.env.WORKSPACES ?? ""),
    cliPath,
    projects: discoverProjects(root),
  });
  const output = `cli=${cli}\nlibraries=${JSON.stringify(libraries)}\n`;
  process.stdout.write(output);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, output);
  }
}
