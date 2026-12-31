/**
 * Dependency manifests that platform detection reads: which file names hold
 * an ecosystem's dependencies, and parsers that turn each into runtime and
 * development dependency names. The parsers are line-based and tolerate
 * broken files, returning what they could read; detection needs names, not
 * versions or a full TOML, YAML, or XML parser.
 */

import { logger } from "../logger.js";

const log = logger.withTag("platform-detect");

/** Dependency names read from one manifest. */
export type ManifestDependencies = {
  /** Runtime dependencies */
  readonly dependencies: ReadonlySet<string>;
  /** Development-only dependencies (dev, test, and optional groups) */
  readonly devDependencies: ReadonlySet<string>;
  /** Package name other local packages depend on it by */
  readonly name?: string | undefined;
  /**
   * What the manifest says about the package being an app or a library,
   * such as `private`, `startScript`, or `exports`; see {@link PACKAGE_TRAITS}
   */
  readonly traits?: ReadonlySet<PackageTrait>;
  /** Workspace member patterns, relative to the manifest's directory */
  readonly workspaces?: readonly string[];
  /** Other local packages it depends on, as paths relative to the manifest's directory */
  readonly localDependencies?: readonly string[];
};

/**
 * App-or-library traits a manifest can declare. Each becomes a scorer
 * feature (`pkg:<trait>`), so calibration decides what each is worth.
 */
export const PACKAGE_TRAITS = [
  /** A public package API: `exports`/`module`/`types`, a composer or Gradle library */
  "exports",
  /** `main` in `package.json` */
  "main",
  /** `publishConfig`, a NuGet package ID, a pyproject build backend or classifiers */
  "published",
  /** `private: true`, pubspec `publish_to: none`, Poetry `package-mode = false` */
  "private",
  /** An executable: `bin`, `[project.scripts]`, `OutputType Exe`, Gradle `application` */
  "bin",
  /** A `start`, `serve`, or `preview` script */
  "startScript",
  /** A `dev` or `develop` script */
  "devScript",
  /** Declares workspace members */
  "workspaceRoot",
] as const;

export type PackageTrait = (typeof PACKAGE_TRAITS)[number];

type Parser = (content: string) => ManifestDependencies;

type Deps = { dependencies: Set<string>; devDependencies: Set<string> };

function emptyDeps(): Deps {
  return { dependencies: new Set(), devDependencies: new Set() };
}

function objectKeys(value: unknown): string[] {
  return value && typeof value === "object" ? Object.keys(value) : [];
}

export function parseJson(
  content: string,
): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(content);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch (error) {
    // A broken manifest has no dependencies to read; detection goes on.
    log.debug("Skipping a manifest that isn't valid JSON", error);
    return;
  }
}

export function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];
}

function parsePackageJson(content: string): ManifestDependencies {
  const pkg = parseJson(content) ?? {};
  const scripts = new Set(objectKeys(pkg["scripts"]));
  const workspacesField = pkg["workspaces"];
  const workspaces = Array.isArray(workspacesField)
    ? stringArray(workspacesField)
    : stringArray(
        (workspacesField as Record<string, unknown> | undefined)?.["packages"],
      );
  const traits = new Set<PackageTrait>();
  if (
    ["exports", "module", "types", "typings"].some((k) => pkg[k] !== undefined)
  ) {
    traits.add("exports");
  }
  if (typeof pkg["main"] === "string") {
    traits.add("main");
  }
  if (pkg["publishConfig"] !== undefined) {
    traits.add("published");
  }
  if (pkg["private"] === true) {
    traits.add("private");
  }
  if (pkg["bin"] !== undefined) {
    traits.add("bin");
  }
  if (["start", "serve", "preview"].some((k) => scripts.has(k))) {
    traits.add("startScript");
  }
  if (scripts.has("dev") || scripts.has("develop")) {
    traits.add("devScript");
  }
  if (workspacesField !== undefined) {
    traits.add("workspaceRoot");
  }
  return {
    dependencies: new Set([
      ...objectKeys(pkg["dependencies"]),
      ...objectKeys(pkg["peerDependencies"]),
    ]),
    devDependencies: new Set(objectKeys(pkg["devDependencies"])),
    name: typeof pkg["name"] === "string" ? pkg["name"] : undefined,
    traits,
    workspaces,
  };
}

function parseComposerJson(content: string): ManifestDependencies {
  const composer = parseJson(content) ?? {};
  return {
    dependencies: new Set(objectKeys(composer["require"])),
    devDependencies: new Set(objectKeys(composer["require-dev"])),
    name: typeof composer["name"] === "string" ? composer["name"] : undefined,
    traits: new Set<PackageTrait>(
      composer["type"] === "library" ? ["exports"] : [],
    ),
  };
}

/** PEP 503 normalized Python distribution name of a requirement string. */
function pythonName(requirement: string): string | undefined {
  const match = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(requirement);
  return match?.[1]?.toLowerCase().replace(/[-_.]+/g, "-");
}

function parseRequirementsTxt(content: string): ManifestDependencies {
  const deps = emptyDeps();
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("-") || trimmed.startsWith("#")) {
      continue;
    }
    const name = pythonName(trimmed);
    if (name) {
      deps.dependencies.add(name);
    }
  }
  return deps;
}

const QUOTED_STRING_RE = /["']([^"']+)["']/g;

/** Whether a TOML line closes an array, ignoring `]` inside strings (`celery[redis]`). */
function closesArray(line: string): boolean {
  return line.replace(QUOTED_STRING_RE, "").includes("]");
}

/** PEP 735 dependency group names that hold runtime dependencies. */
const RUNTIME_GROUP_RE = /^(?:prod|production|runtime|main|server|app)$/;

/**
 * Reads PEP 621 (`[project]`), PEP 735 (`[dependency-groups]`), and Poetry
 * dependency tables. Runtime: `project.dependencies` and
 * `tool.poetry.dependencies`; everything else is development.
 */
function parsePyprojectToml(content: string): ManifestDependencies {
  const deps = emptyDeps();
  let name: string | undefined;
  const traits = new Set<PackageTrait>();
  const workspaces: string[] = [];
  let inMembers = false;
  let table = "";
  let inArray: Set<string> | undefined;
  for (const raw of content.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    const header = /^\[\[?([^\]]+)\]\]?$/.exec(line);
    if (header?.[1]) {
      table = header[1].trim();
      inArray = undefined;
      inMembers = false;
      if (table === "project.scripts" || table === "tool.poetry.scripts") {
        traits.add("bin");
      }
      // A build backend builds the project into a distributable package.
      if (table === "build-system") {
        traits.add("published");
      }
      continue;
    }
    if (inMembers) {
      for (const m of line.matchAll(QUOTED_STRING_RE)) {
        if (m[1]) {
          workspaces.push(m[1]);
        }
      }
      inMembers = !closesArray(line);
      continue;
    }
    if (inArray) {
      for (const m of line.matchAll(QUOTED_STRING_RE)) {
        const name = m[1] && pythonName(m[1]);
        if (name) {
          inArray.add(name);
        }
      }
      if (closesArray(line)) {
        inArray = undefined;
      }
      continue;
    }
    const keyValue = /^([A-Za-z0-9_.-]+|"[^"]+")\s*=\s*(.*)$/.exec(line);
    if (!(keyValue?.[1] && keyValue[2] !== undefined)) {
      continue;
    }
    const key = keyValue[1].replace(/"/g, "");
    const value = keyValue[2];
    if (
      table === "tool.poetry" &&
      key === "package-mode" &&
      value === "false"
    ) {
      traits.add("private");
      continue;
    }
    if (key === "classifiers" && table === "project") {
      traits.add("published");
    }
    if (key === "name" && (table === "project" || table === "tool.poetry")) {
      name = pythonName(value.replace(/["']/g, ""));
      continue;
    }
    if (table === "tool.uv.workspace" && key === "members") {
      for (const m of value.matchAll(QUOTED_STRING_RE)) {
        if (m[1]) {
          workspaces.push(m[1]);
        }
      }
      inMembers = value.startsWith("[") && !closesArray(value.slice(1));
      continue;
    }
    // A PEP 735 group named like `prod` holds runtime dependencies (Zulip
    // keeps Django there); `dev`, `test`, `docs`, and the rest don't.
    const isProjectDeps =
      (table === "project" && key === "dependencies") ||
      (table === "dependency-groups" && RUNTIME_GROUP_RE.test(key));
    const isDevArray =
      table === "dependency-groups" ||
      table === "project.optional-dependencies";
    if (value.startsWith("[") && (isProjectDeps || isDevArray)) {
      inArray = isProjectDeps ? deps.dependencies : deps.devDependencies;
      for (const m of value.matchAll(QUOTED_STRING_RE)) {
        const name = m[1] && pythonName(m[1]);
        if (name) {
          inArray.add(name);
        }
      }
      if (closesArray(value.slice(1))) {
        inArray = undefined;
      }
      continue;
    }
    const poetryName = pythonName(key);
    if (!poetryName || poetryName === "python") {
      continue;
    }
    if (table === "tool.poetry.dependencies") {
      deps.dependencies.add(poetryName);
    } else if (
      table === "tool.poetry.dev-dependencies" ||
      /^tool\.poetry\.group\.[^.]+\.dependencies$/.test(table)
    ) {
      deps.devDependencies.add(poetryName);
    }
  }
  if (workspaces.length > 0) {
    traits.add("workspaceRoot");
  }
  return { ...deps, name, traits, workspaces };
}

function parsePipfile(content: string): ManifestDependencies {
  const deps = emptyDeps();
  let target: Set<string> | undefined;
  for (const raw of content.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      target =
        header[1] === "packages"
          ? deps.dependencies
          : header[1] === "dev-packages"
            ? deps.devDependencies
            : undefined;
      continue;
    }
    const key = /^([A-Za-z0-9_.-]+|"[^"]+")\s*=/.exec(line)?.[1];
    const name = key && pythonName(key.replace(/"/g, ""));
    if (target && name) {
      target.add(name);
    }
  }
  return deps;
}

/**
 * `gem` lines. Gems in a `group` block that names only the development or
 * test groups are development; other `do … end` blocks are tracked so their
 * `end` doesn't close a group.
 */
function parseGemfile(content: string): ManifestDependencies {
  const deps = emptyDeps();
  const groups: boolean[] = [];
  for (const raw of content.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    if (/\bdo\s*(?:\|[^|]*\|)?$/.test(line)) {
      groups.push(
        line.startsWith("group") && !/:(?!development\b|test\b)\w+/.test(line),
      );
      continue;
    }
    // Other blocks that an `end` closes; a trailing `if`/`unless` starts none.
    if (/^(?:if|unless|case|begin|while|until)\b/.test(line)) {
      groups.push(false);
      continue;
    }
    if (line === "end" && groups.length > 0) {
      groups.pop();
      continue;
    }
    const gem = /^gem\s+["']([^"']+)["']/.exec(line)?.[1];
    if (gem) {
      (groups.includes(true) ? deps.devDependencies : deps.dependencies).add(
        gem,
      );
    }
  }
  return deps;
}

function parseGoMod(content: string): ManifestDependencies {
  const deps = emptyDeps();
  let name: string | undefined;
  let inBlock = false;
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    if (/^require\s*\($/.test(line)) {
      inBlock = true;
      continue;
    }
    if (inBlock && line === ")") {
      inBlock = false;
      continue;
    }
    const moduleName = /^module\s+(\S+)/.exec(line)?.[1];
    if (moduleName) {
      name = moduleName;
      continue;
    }
    const spec = inBlock ? line : /^require\s+(.+)$/.exec(line)?.[1];
    const module = spec?.split(/\s+/)[0];
    // `// indirect` modules are transitive; the app doesn't import them.
    if (module && !module.startsWith("//") && !/\/\/\s*indirect\b/.test(spec)) {
      deps.dependencies.add(module);
    }
  }
  return { ...deps, name };
}

/** Top-level keys of the `dependencies` and `dev_dependencies` maps. */
function parsePubspecYaml(content: string): ManifestDependencies {
  const deps = emptyDeps();
  const name = /^name:\s*["']?([\w-]+)/m.exec(content)?.[1];
  const traits = new Set<PackageTrait>(
    /^publish_to:\s*["']?none\b/m.test(content) ? ["private"] : [],
  );
  let target: Set<string> | undefined;
  let indent: number | undefined;
  for (const raw of content.split("\n")) {
    if (raw.trim() === "" || raw.trimStart().startsWith("#")) {
      continue;
    }
    const lineIndent = raw.length - raw.trimStart().length;
    if (lineIndent === 0) {
      const key = /^([A-Za-z_]+):/.exec(raw)?.[1];
      target =
        key === "dependencies"
          ? deps.dependencies
          : key === "dev_dependencies"
            ? deps.devDependencies
            : undefined;
      indent = undefined;
      continue;
    }
    indent ??= lineIndent;
    const key = /^\s*([A-Za-z0-9_]+):/.exec(raw)?.[1];
    if (target && lineIndent === indent && key) {
      target.add(key);
    }
  }
  return { ...deps, name, traits };
}

/** `groupId:artifactId` of each dependency, plugin, and the parent POM. */
function parsePomXml(content: string): ManifestDependencies {
  const deps = emptyDeps();
  const block = /<(dependency|plugin|parent)>([\s\S]*?)<\/\1>/g;
  for (const match of content.matchAll(block)) {
    const body = match[2] ?? "";
    const group = /<groupId>\s*([^<\s]+)\s*<\/groupId>/.exec(body)?.[1];
    const artifact = /<artifactId>\s*([^<\s]+)\s*<\/artifactId>/.exec(
      body,
    )?.[1];
    if (!artifact) {
      continue;
    }
    const scope = /<scope>\s*(test|provided)\s*<\/scope>/.test(body);
    (scope ? deps.devDependencies : deps.dependencies).add(
      `${group ?? ""}:${artifact}`,
    );
  }
  const modules = /<modules>([\s\S]*?)<\/modules>/.exec(content)?.[1] ?? "";
  const workspaces = [...modules.matchAll(/<module>\s*([^<\s]+)\s*<\/module>/g)]
    .map((m) => m[1] ?? "")
    .filter(Boolean);
  return {
    ...deps,
    traits: new Set<PackageTrait>(
      workspaces.length > 0 ? ["workspaceRoot"] : [],
    ),
    workspaces,
  };
}

const GRADLE_COORDINATE_RE = /["']([\w.-]+):([\w.-]+)(?::[^"']*)?["']/g;
const GRADLE_PLUGIN_RE =
  /(?:id\s*\(?\s*["']([\w.-]+)["']|apply\s+plugin:\s*["']([\w.-]+)["']|alias\s*\(?\s*libs\.plugins\.([\w.]+)\s*\)?)/g;

/** `/* … *\/` and `//` comments; a `//` needs a line start or whitespace before it, so `https://` stays. */
const GRADLE_COMMENT_RE = /\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm;

/** `apply false` after a plugin id, optionally behind `version "…"` or `.version("…")` */
const APPLY_FALSE_RE =
  /^\s*\)?\s*(?:\.?version\s*\(?\s*["'][^"']*["']\s*\)?\s*)?apply\s*\(?\s*false/;

/**
 * Gradle build scripts and version catalogs: `group:artifact` coordinates
 * become dependencies, and plugins a build script applies become
 * `plugin:<id>`. Plugins declared with `apply false` and catalog plugin
 * entries are left out: they make a plugin available, not used. A catalog
 * alias such as `libs.plugins.android.application` maps to the plugin ID
 * `com.android.application`, its usual target.
 */
function parseGradle(raw: string): ManifestDependencies {
  const deps = emptyDeps();
  const content = raw.replace(GRADLE_COMMENT_RE, "$1");
  for (const m of content.matchAll(GRADLE_COORDINATE_RE)) {
    deps.dependencies.add(`${m[1]}:${m[2]}`);
  }
  for (const m of content.matchAll(GRADLE_PLUGIN_RE)) {
    const rest = content.slice(m.index + m[0].length).split("\n", 1)[0] ?? "";
    if (APPLY_FALSE_RE.test(rest)) {
      continue;
    }
    const id = m[1] ?? m[2];
    if (id) {
      deps.dependencies.add(`plugin:${id}`);
    }
    if (m[3] === "android.application") {
      deps.dependencies.add("plugin:com.android.application");
    }
  }
  for (const m of content.matchAll(
    /group\s*=\s*["']([\w.-]+)["']\s*,\s*name\s*=\s*["']([\w.-]+)["']/g,
  )) {
    deps.dependencies.add(`${m[1]}:${m[2]}`);
  }
  // Other modules of the build: project(":core:data") or projects.core.data
  for (const m of content.matchAll(
    /\bproject\s*\(\s*(?:path\s*[:=]\s*)?["'](:[\w.:-]+)["']|\bprojects\.([\w.]+)/g,
  )) {
    const path = m[1] ?? `:${(m[2] ?? "").replace(/\./g, ":")}`;
    deps.dependencies.add(`gradle-project:${path}`);
  }
  const traits = new Set<PackageTrait>();
  if (
    deps.dependencies.has("plugin:java-library") ||
    deps.dependencies.has("plugin:com.android.library")
  ) {
    traits.add("exports");
  }
  if (deps.dependencies.has("plugin:application")) {
    traits.add("bin");
  }
  return { ...deps, traits };
}

/** NuGet `PackageReference`s, and the project SDK as `sdk:<name>`. */
function parseCsproj(content: string): ManifestDependencies {
  const deps = emptyDeps();
  const sdk = /<Project\s+Sdk\s*=\s*"([^"]+)"/.exec(content)?.[1];
  if (sdk) {
    deps.dependencies.add(`sdk:${sdk}`);
  }
  for (const m of content.matchAll(
    /<PackageReference\s+[^>]*Include\s*=\s*"([^"]+)"/g,
  )) {
    if (m[1]) {
      deps.dependencies.add(m[1]);
    }
  }
  if (/<UseMaui>\s*true\s*</i.test(content)) {
    deps.dependencies.add("property:UseMaui");
  }
  const traits = new Set<PackageTrait>();
  if (/<OutputType>\s*(?:Win)?Exe\s*</i.test(content)) {
    traits.add("bin");
  }
  if (/<(?:PackageId|IsPackable>\s*true)\b/i.test(content)) {
    traits.add("published");
  }
  const localDependencies = [
    ...content.matchAll(/<ProjectReference\s+[^>]*Include\s*=\s*"([^"]+)"/g),
  ].map((m) => (m[1] ?? "").replace(/\\/g, "/"));
  return { ...deps, traits, localDependencies };
}

/**
 * Xcode projects: the SDKs their targets build for (`SDKROOT`,
 * `SUPPORTED_PLATFORMS`) become `sdk:<name>`, such as `sdk:iphoneos`, the
 * way a `.csproj` file's `Sdk` does.
 */
function parsePbxproj(content: string): ManifestDependencies {
  const deps = emptyDeps();
  for (const m of content.matchAll(
    /\b(?:SDKROOT = (\w+)|SUPPORTED_PLATFORMS = "([^"]*)")/g,
  )) {
    for (const sdk of (m[1] ?? m[2] ?? "").split(/\s+/)) {
      if (sdk && !sdk.endsWith("simulator")) {
        deps.dependencies.add(`sdk:${sdk}`);
      }
    }
  }
  return deps;
}

const PARSERS_BY_NAME: Readonly<Record<string, Parser>> = {
  "package.json": parsePackageJson,
  "composer.json": parseComposerJson,
  "pyproject.toml": parsePyprojectToml,
  Pipfile: parsePipfile,
  Gemfile: parseGemfile,
  "go.mod": parseGoMod,
  "pubspec.yaml": parsePubspecYaml,
  "pom.xml": parsePomXml,
  "build.gradle": parseGradle,
  "build.gradle.kts": parseGradle,
  "libs.versions.toml": parseGradle,
  "project.pbxproj": parsePbxproj,
};

/** Ecosystem (`base_platform` of a rule) of each manifest parser. */
const ECOSYSTEM_BY_PARSER = new Map<Parser, string>([
  [parsePackageJson, "javascript"],
  [parseComposerJson, "php"],
  [parsePyprojectToml, "python"],
  [parsePipfile, "python"],
  [parseRequirementsTxt, "python"],
  [parseGemfile, "ruby"],
  [parseGoMod, "go"],
  [parsePubspecYaml, "dart"],
  [parsePomXml, "java"],
  [parseGradle, "java"],
  [parseCsproj, "dotnet"],
  [parsePbxproj, "apple"],
]);

function parserFor(path: string): Parser | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (
    /^requirements(?:[-_.][\w.-]*)?\.txt$/.test(name) ||
    /(?:^|\/)requirements\/[^/]+\.txt$/.test(path)
  ) {
    return parseRequirementsTxt;
  }
  if (name.endsWith(".csproj")) {
    return parseCsproj;
  }
  return PARSERS_BY_NAME[name];
}

/** Whether a repository-relative path is a manifest detection reads. */
export function isManifest(path: string): boolean {
  return parserFor(path) !== undefined;
}

/**
 * Directories whose files describe the directory above them: a
 * `requirements/` folder of pinned files, Gradle's `gradle/` folder of
 * version catalogs, and an Xcode project's `.xcodeproj` bundle.
 */
const DELEGATING_DIRS = new Set(["requirements", "gradle"]);

/**
 * The directory a manifest describes ('' = root): its own, or the one above
 * a delegating folder.
 */
export function manifestScope(path: string): string {
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const base = dir.slice(dir.lastIndexOf("/") + 1);
  if (DELEGATING_DIRS.has(base) || base.endsWith(".xcodeproj")) {
    return dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : "";
  }
  return dir;
}

/** A parsed manifest, its ecosystem, and the directory it describes. */
export type ParsedManifest = ManifestDependencies & {
  readonly path: string;
  readonly scope: string;
  readonly ecosystem: string;
};

/**
 * Parse one manifest, or return `undefined` when `path` isn't one.
 */
export function parseManifest(
  path: string,
  content: string,
): ParsedManifest | undefined {
  const parser = parserFor(path);
  if (!parser) {
    return;
  }
  return {
    ...parser(content),
    path,
    scope: manifestScope(path),
    ecosystem: ECOSYSTEM_BY_PARSER.get(parser) ?? "",
  };
}
