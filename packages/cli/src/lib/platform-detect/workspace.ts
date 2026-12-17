/**
 * Workspace graph for platform detection: which directories are workspace
 * roots, which are workspace members, and which other local packages
 * depend on. The scorer uses them to tell apps from the libraries next to
 * them in a monorepo.
 *
 * Reads the workspace declarations of each ecosystem: `workspaces` in
 * `package.json`, `pnpm-workspace.yaml`, `lerna.json`, Nx `project.json`
 * files, `go.work`, Gradle settings, Maven `<modules>`, uv workspaces, and
 * Visual Studio solutions. Local dependencies come from package names,
 * .NET `ProjectReference`s, and Gradle `project(":…")` references.
 */

import { posix } from "node:path";
import { type ParsedManifest, parseJson, stringArray } from "./manifests.js";

/** Workspace roots, members, and the packages others depend on. */
export type WorkspaceGraph = {
  /** Directories that declare workspace members */
  readonly roots: ReadonlySet<string>;
  /** Directories a workspace declares as members */
  readonly members: ReadonlySet<string>;
  /** Directories another local package depends on */
  readonly dependedOn: ReadonlySet<string>;
};

/** Workspace declarations detection reads; Nx and Turborepo roots need only their file's presence. */
const WORKSPACE_FILE_NAMES = new Set([
  "pnpm-workspace.yaml",
  "lerna.json",
  "go.work",
  "settings.gradle",
  "settings.gradle.kts",
]);

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function dirName(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

/** Join and normalize a repository-relative path; `undefined` if it leaves the root. */
function joinPath(base: string, relative: string): string | undefined {
  const joined = posix.normalize(posix.join(base || ".", relative));
  if (joined === "..") {
    return;
  }
  if (joined.startsWith("../")) {
    return;
  }
  return joined === "." ? "" : joined.replace(/\/+$/, "");
}

/** Whether detection must read a file to know the workspace layout. */
export function isWorkspaceFile(path: string): boolean {
  const name = baseName(path);
  return WORKSPACE_FILE_NAMES.has(name) || name.endsWith(".sln");
}

/** A workspace member glob (`packages/*`, `apps/**`) as a regular expression. */
export function globToRegExp(pattern: string): RegExp {
  let source = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i] ?? "";
    if (c === "*" && pattern[i + 1] === "*") {
      i += 1;
      if (pattern[i + 1] === "/") {
        i += 1;
        source += "(?:.*/)?";
      } else {
        source += ".*";
      }
    } else if (c === "*") {
      source += "[^/]*";
    } else if (c === "?") {
      source += "[^/]";
    } else {
      source += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`);
}

/** Member patterns of one workspace root, resolved against its directory. */
type MemberPatterns = { readonly base: string; readonly patterns: string[] };

function quotedStrings(text: string): string[] {
  return [...text.matchAll(/["']([^"']+)["']/g)].map((m) => m[1] ?? "");
}

function pnpmPatterns(content: string): string[] {
  const block = /^packages:\s*\n((?:[ \t]+-.*\n?|[ \t]*#.*\n?|\s*\n)*)/m.exec(
    content,
  )?.[1];
  return (block ?? "")
    .split("\n")
    .map((line) => /^\s*-\s*["']?([^"'#\s]+)["']?/.exec(line)?.[1] ?? "")
    .filter(Boolean);
}

function lernaPatterns(content: string): string[] {
  return stringArray(parseJson(content)?.["packages"]);
}

function goWorkPatterns(content: string): string[] {
  const uses: string[] = [];
  for (const m of content.matchAll(/^use\s*\(([\s\S]*?)\)|^use\s+(\S+)/gm)) {
    const body = m[1] ?? m[2] ?? "";
    for (const token of body.split(/\s+/)) {
      if (token && !token.startsWith("//")) {
        uses.push(token);
      }
    }
  }
  return uses;
}

/**
 * Gradle `include(":app", ":lib:core")` / `include ':app'` as directories,
 * including a parenthesized list across lines. `includeBuild` names a
 * composite build, not a module.
 */
function gradleIncludes(content: string): string[] {
  const dirs: string[] = [];
  for (const m of content.matchAll(
    /\binclude(?:\s*\(([^)]*)\)|[ \t]+([^\n]*))/g,
  )) {
    for (const path of quotedStrings(m[1] ?? m[2] ?? "")) {
      dirs.push(path.replace(/^:/, "").replace(/:/g, "/"));
    }
  }
  return dirs;
}

/** Project directories a Visual Studio solution lists. */
function solutionProjects(content: string): string[] {
  return [
    ...content.matchAll(
      /Project\("[^"]*"\)\s*=\s*"[^"]*",\s*"([^"]+\.(?:cs|fs|vb)proj)"/g,
    ),
  ].map((m) => dirName((m[1] ?? "").replace(/\\/g, "/")));
}

function memberPatterns(
  files: readonly string[],
  contents: ReadonlyMap<string, string>,
  manifests: readonly ParsedManifest[],
): MemberPatterns[] {
  const result: MemberPatterns[] = manifests
    .filter((m) => (m.workspaces ?? []).length > 0)
    .map((m) => ({ base: m.scope, patterns: [...(m.workspaces ?? [])] }));
  const nxRoots: string[] = [];
  for (const file of files) {
    const name = baseName(file);
    const base = dirName(file);
    const content = contents.get(file) ?? "";
    if (name === "pnpm-workspace.yaml") {
      result.push({ base, patterns: pnpmPatterns(content) });
    } else if (name === "lerna.json") {
      result.push({ base, patterns: lernaPatterns(content) });
    } else if (name === "go.work") {
      result.push({ base, patterns: goWorkPatterns(content) });
    } else if (name === "settings.gradle" || name === "settings.gradle.kts") {
      result.push({ base, patterns: gradleIncludes(content) });
    } else if (name.endsWith(".sln")) {
      result.push({ base, patterns: solutionProjects(content) });
    } else if (name === "nx.json" || name === "turbo.json") {
      // Turborepo members come from the package manager's workspaces.
      if (name === "nx.json") {
        nxRoots.push(base);
      }
      result.push({ base, patterns: [] });
    }
  }
  for (const root of nxRoots) {
    const projects = files
      .filter((f) => baseName(f) === "project.json")
      .map(dirName)
      .filter((d) => root === "" || d.startsWith(`${root}/`))
      .map((d) => (root === "" ? d : d.slice(root.length + 1)));
    result.push({ base: root, patterns: projects });
  }
  return result;
}

/** Directories that match a workspace's member patterns. */
function resolveMembers(
  workspace: MemberPatterns,
  dirs: readonly string[],
): string[] {
  const include: RegExp[] = [];
  const exclude: RegExp[] = [];
  for (const raw of workspace.patterns) {
    const negated = raw.startsWith("!");
    const resolved = joinPath(
      workspace.base,
      (negated ? raw.slice(1) : raw).replace(/\/+$/, ""),
    );
    if (resolved === undefined) {
      continue;
    }
    (negated ? exclude : include).push(globToRegExp(resolved));
  }
  return dirs.filter(
    (dir) =>
      dir !== workspace.base &&
      include.some((re) => re.test(dir)) &&
      !exclude.some((re) => re.test(dir)),
  );
}

/** Nearest directory at or above `scope` that holds Gradle settings. */
function gradleRoot(scope: string, fileSet: ReadonlySet<string>): string {
  for (let dir: string | undefined = scope; dir !== undefined;) {
    const prefix = dir === "" ? "" : `${dir}/`;
    if (
      fileSet.has(`${prefix}settings.gradle`) ||
      fileSet.has(`${prefix}settings.gradle.kts`)
    ) {
      return dir;
    }
    dir = dir === "" ? undefined : dirName(dir);
  }
  return "";
}

function dependedOnScopes(
  manifests: readonly ParsedManifest[],
  fileSet: ReadonlySet<string>,
): Set<string> {
  const scopesByName = new Map<string, Set<string>>();
  for (const m of manifests) {
    if (m.name) {
      const scopes = scopesByName.get(m.name) ?? new Set<string>();
      scopes.add(m.scope);
      scopesByName.set(m.name, scopes);
    }
  }
  const result = new Set<string>();
  for (const m of manifests) {
    for (const dep of [...m.dependencies, ...m.devDependencies]) {
      if (dep.startsWith("gradle-project:")) {
        const target = joinPath(
          gradleRoot(m.scope, fileSet),
          dep.slice("gradle-project::".length).replace(/:/g, "/"),
        );
        if (target !== undefined && target !== m.scope) {
          result.add(target);
        }
        continue;
      }
      for (const scope of scopesByName.get(dep) ?? []) {
        if (scope !== m.scope) {
          result.add(scope);
        }
      }
    }
    for (const ref of m.localDependencies ?? []) {
      const target = joinPath(dirName(m.path), ref);
      if (target !== undefined && dirName(target) !== m.scope) {
        result.add(dirName(target));
      }
    }
  }
  return result;
}

/** The workspace graph of a file tree. */
export function analyzeWorkspaces(index: {
  readonly files: readonly string[];
  readonly dirs: readonly string[];
  readonly contents: ReadonlyMap<string, string>;
  readonly manifests: readonly ParsedManifest[];
}): WorkspaceGraph {
  // Every file: Nx roots and members come from `nx.json` and `project.json`
  // presence, not contents.
  const workspaces = memberPatterns(
    index.files,
    index.contents,
    index.manifests,
  );
  const allDirs = ["", ...index.dirs];
  const members = new Set(
    workspaces.flatMap((w) => resolveMembers(w, allDirs)),
  );
  return {
    roots: new Set(workspaces.map((w) => w.base)),
    members,
    dependedOn: dependedOnScopes(index.manifests, new Set(index.files)),
  };
}
