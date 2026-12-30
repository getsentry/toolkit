/**
 * Static platform detection: find the Sentry platforms a project's apps run
 * on from its file tree and dependency manifests, with no network or LLM.
 *
 * Rules (`rules.json`) say which signals point at a platform, in the rule
 * format of Sentry's repository platform detector
 * (`src/sentry/integrations/github/platform_registry.py` in getsentry/sentry):
 * `every`/`some` lists of `path`, `match_content`, `match_package`,
 * `match_dir`, and `match_ext` rules, matched within one directory, plus
 * `supersedes`. A `none` list, which Sentry's format lacks, rules a
 * directory out. The scorer (`scorer.ts`) weighs the signals found for each
 * candidate with a fitted model instead of hand-set priorities.
 *
 * Detection reads a {@link FileSource}, so the calibration script can run it
 * on a git tree without checking the repository out.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { mapBounded } from "../fan-out.js";
import {
  CONCURRENCY_LIMIT,
  DEFAULT_SKIP_DIRS,
  DSN_ADDITIONAL_SKIP_DIRS,
} from "../scan/constants.js";
import { logger } from "../logger.js";
import { PLATFORM_SNAPSHOT } from "../platform-snapshot.js";
import { walkFiles } from "../scan/walker.js";
import { isManifest, type ParsedManifest, parseManifest } from "./manifests.js";
import {
  analyzeWorkspaces,
  isWorkspaceFile,
  type WorkspaceGraph,
} from "./workspace.js";
import model from "./model.json" with { type: "json" };
import rules from "./rules.json" with { type: "json" };
import {
  type DetectionLevel,
  selectPlatforms,
  levelOf,
  type PlatformModel,
  scoreFeatures,
} from "./scorer.js";

/** One detection rule; see the module comment for the format. */
type DetectorRule = {
  /** File name, or path relative to the matched directory */
  readonly path?: string;
  /** Regex the file (`path` or `match_ext`) must match */
  readonly match_content?: string;
  /** Dependency name in the ecosystem's manifests; a trailing `*` matches a prefix */
  readonly match_package?: string;
  /** Directory name; a leading `.` matches a suffix (`.xcodeproj`) */
  readonly match_dir?: string;
  /** File extension, such as `.csproj` */
  readonly match_ext?: string;
};

/** Rules for one platform. */
export type FrameworkDef = {
  /** Sentry platform ID */
  readonly platform: string;
  /** Ecosystem whose manifests `match_package` reads */
  readonly base_platform: string;
  /** All must match in one directory */
  readonly every?: readonly DetectorRule[];
  /** At least one must match (in a directory `every` matched, if set) */
  readonly some?: readonly DetectorRule[];
  /** None may match in the directory */
  readonly none?: readonly DetectorRule[];
  /** Platforms this one makes redundant in the same app */
  readonly supersedes?: readonly string[];
  /** The ecosystem's bare platform, for apps no framework rule matches */
  readonly fallback?: boolean;
};

/** Kinds of evidence a rule match gives; see {@link candidateFeatures}. */
type SignalKind =
  | "dependency"
  | "devDependency"
  | "configFile"
  | "content"
  | "layout";

/** One piece of evidence for a candidate. */
type Signal = {
  readonly kind: SignalKind;
  /** The rule that matched, such as `pkg=next` or `file=next.config.js` */
  readonly rule: string;
  /** What matched, for people: `next in apps/web/package.json` */
  readonly detail: string;
};

/** A platform an app may run on, with its score. */
export type PlatformCandidate = {
  /** Sentry platform ID */
  readonly platform: string;
  /** Probability from the scorer, 0–1 */
  readonly confidence: number;
  readonly level: DetectionLevel;
  /** What matched */
  readonly evidence: readonly string[];
  /** Scorer features, for calibration */
  readonly features: readonly string[];
};

/** One app (directory) and its candidates, most likely first. */
export type DetectedApp = {
  /** Directory relative to the detection root ('' = root) */
  readonly path: string;
  readonly candidates: readonly PlatformCandidate[];
  /** The platforms the app runs on, most likely first; see `selectPlatforms` */
  readonly platforms: readonly string[];
  /** Sentry SDK packages its manifests already depend on, per the release registry snapshot */
  readonly sentrySdks: readonly string[];
};

/** Files to detect from: their paths, and a way to read some of them. */
export type FileSource = {
  /** POSIX paths relative to the root */
  readonly files: readonly string[];
  /** Read the given files; missing or unreadable ones are left out */
  read(paths: readonly string[]): Promise<ReadonlyMap<string, string>>;
};

/** Options of {@link detectPlatforms}. */
export type DetectOptions = {
  /** Rules to match; defaults to the bundled ones */
  readonly frameworks?: readonly FrameworkDef[];
  /** Model to score with; defaults to the bundled one */
  readonly model?: PlatformModel;
  /** Keep candidates below the `low` threshold (calibration needs them) */
  readonly keepAll?: boolean;
};

const log = logger.withTag("platform-detect");

/** The bundled rules. */
export const FRAMEWORKS: readonly FrameworkDef[] = rules.frameworks;

/**
 * Platforms that set up the runtime a framework runs on. Calibration copies
 * them into the model, which `selectPlatforms` reads.
 */
export const RUNTIMES: readonly string[] = rules.runtimes;

/** The bundled model. */
const PLATFORM_MODEL: PlatformModel = model as PlatformModel;

/**
 * Directories never searched: build output and dependencies, tests and
 * fixtures, example apps, and vendored native dependencies, which hold
 * manifests that aren't the project's own.
 */
const SKIP_DIRS = new Set([
  ...DEFAULT_SKIP_DIRS,
  ...DSN_ADDITIONAL_SKIP_DIRS,
  "examples",
  "example",
  "samples",
  "e2e",
  "Pods",
  "Carthage",
]);

function isSkipped(path: string): boolean {
  return path.split("/").some((segment) => SKIP_DIRS.has(segment));
}

function parentDir(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function isAncestorOrSelf(ancestor: string, path: string): boolean {
  return (
    ancestor === "" || path === ancestor || path.startsWith(`${ancestor}/`)
  );
}

/** Directory a file belongs to when `rulePath` (a name or relative path) matches it. */
function scopeForRulePath(file: string, rulePath: string): string | undefined {
  if (file === rulePath) {
    return "";
  }
  return file.endsWith(`/${rulePath}`)
    ? file.slice(0, file.length - rulePath.length - 1)
    : undefined;
}

function packageMatches(pattern: string, names: ReadonlySet<string>): string[] {
  if (pattern.endsWith("*")) {
    const prefix = pattern.slice(0, -1);
    return [...names].filter((name) => name.startsWith(prefix));
  }
  return names.has(pattern) ? [pattern] : [];
}

/** Indexed view of the files detection works on. */
type TreeIndex = {
  readonly files: readonly string[];
  readonly dirs: readonly string[];
  readonly contents: ReadonlyMap<string, string>;
  readonly manifests: readonly ParsedManifest[];
  readonly workspace: WorkspaceGraph;
  /** Directory features from the files in each directory: `deployFile`, `entrypoint`, `gemspec` */
  readonly dirFeatures: ReadonlyMap<string, ReadonlySet<string>>;
};

/** Files that deploy the directory they're in, as a service or site. */
const DEPLOY_FILES = new Set([
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
  "vercel.json",
  "netlify.toml",
  "fly.toml",
  "Procfile",
  "app.yaml",
  "app.yml",
  "serverless.yml",
  "serverless.yaml",
  "render.yaml",
  "railway.json",
  "railway.toml",
  "wrangler.toml",
  "wrangler.json",
  "wrangler.jsonc",
  "Chart.yaml",
  "nixpacks.toml",
  "firebase.json",
  "amplify.yml",
  "apprunner.yaml",
  "Dockerrun.aws.json",
  ".platform.app.yaml",
]);

/** Folders of deployment configuration, for the directory above them. */
const DEPLOY_DIRS = new Set(["k8s", "kubernetes", "helm", "charts", "deploy"]);

/** Files that start a program, relative to its directory. */
const ENTRY_FILES = [
  "main.go",
  "manage.py",
  "wsgi.py",
  "asgi.py",
  "app.py",
  "Program.cs",
  "config.ru",
  "artisan",
  "public/index.php",
  "index.html",
  "server.js",
  "server.ts",
  "src/main.ts",
  "src/main.tsx",
  "src/main.js",
  "src/main.jsx",
  "src/server.ts",
  "src/server.js",
  "src/main/AndroidManifest.xml",
];

/** Folders of program entry points (Go's `cmd/`), for the directory above them. */
const ENTRY_DIRS = new Set(["cmd"]);

function isDockerfile(name: string): boolean {
  return (
    name === "Dockerfile" ||
    name.startsWith("Dockerfile.") ||
    name.toLowerCase().endsWith(".dockerfile")
  );
}

/** Deploy files, entry points, and gemspecs found in each directory. */
function directoryFeatures(
  files: readonly string[],
  dirs: readonly string[],
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  const add = (dir: string, feature: string) => {
    const set = result.get(dir) ?? new Set<string>();
    set.add(feature);
    result.set(dir, set);
  };
  for (const file of files) {
    const name = baseName(file);
    if (DEPLOY_FILES.has(name) || isDockerfile(name)) {
      add(parentDir(file), "deployFile");
    }
    if (name.endsWith(".gemspec")) {
      add(parentDir(file), "gemspec");
    }
    for (const entry of ENTRY_FILES) {
      const scope = scopeForRulePath(file, entry);
      if (scope !== undefined) {
        add(scope, "entrypoint");
      }
    }
  }
  for (const dir of dirs) {
    const name = baseName(dir);
    if (DEPLOY_DIRS.has(name)) {
      add(parentDir(dir), "deployFile");
    }
    if (ENTRY_DIRS.has(name)) {
      add(parentDir(dir), "entrypoint");
    }
  }
  return result;
}

/** Files that content rules need. */
function contentRuleTargets(
  files: readonly string[],
  frameworks: readonly FrameworkDef[],
): string[] {
  const targets = new Set<string>();
  for (const def of frameworks) {
    for (const rule of [
      ...(def.every ?? []),
      ...(def.some ?? []),
      ...(def.none ?? []),
    ]) {
      if (rule.match_content === undefined) {
        continue;
      }
      for (const file of files) {
        const byPath =
          rule.path !== undefined &&
          scopeForRulePath(file, rule.path) !== undefined;
        const byExt =
          rule.match_ext !== undefined && file.endsWith(rule.match_ext);
        if (byPath || byExt) {
          targets.add(file);
        }
      }
    }
  }
  return [...targets];
}

async function buildIndex(
  source: FileSource,
  frameworks: readonly FrameworkDef[],
): Promise<TreeIndex> {
  const files = source.files.filter((file) => !isSkipped(file));
  const dirs = new Set<string>();
  for (const file of files) {
    for (let dir = parentDir(file); dir !== ""; dir = parentDir(dir)) {
      if (dirs.has(dir)) {
        break;
      }
      dirs.add(dir);
    }
  }
  const toRead = new Set([
    ...files.filter(isManifest),
    ...files.filter(isWorkspaceFile),
    ...contentRuleTargets(files, frameworks),
  ]);
  const contents = await source.read([...toRead]);
  const manifests: ParsedManifest[] = [];
  for (const [path, content] of contents) {
    const manifest = parseManifest(path, content);
    if (manifest) {
      manifests.push(manifest);
    }
  }
  const dirList = [...dirs];
  return {
    files,
    dirs: dirList,
    contents,
    manifests,
    workspace: analyzeWorkspaces({ files, dirs: dirList, contents, manifests }),
    dirFeatures: directoryFeatures(files, dirList),
  };
}

/** Identity of a rule, for evidence features (`sig:<platform>:<rule>`). */
function ruleId(rule: DetectorRule): string {
  if (rule.match_package !== undefined) {
    return `pkg=${rule.match_package}`;
  }
  if (rule.match_dir !== undefined) {
    return `dir=${rule.match_dir}`;
  }
  const target = rule.path ?? `*${rule.match_ext ?? ""}`;
  return rule.match_content === undefined
    ? `file=${target}`
    : `content=${target}`;
}

/** Directories where one rule matches, with the evidence found in each. */
function matchRule(
  rule: DetectorRule,
  def: FrameworkDef,
  index: TreeIndex,
): Map<string, Signal[]> {
  const found = new Map<string, Signal[]>();
  const id = ruleId(rule);
  const add = (scope: string, signal: Omit<Signal, "rule">) => {
    const list = found.get(scope) ?? [];
    list.push({ ...signal, rule: id });
    found.set(scope, list);
  };

  if (rule.match_package !== undefined) {
    for (const manifest of index.manifests) {
      if (manifest.ecosystem !== def.base_platform) {
        continue;
      }
      const runtime = packageMatches(rule.match_package, manifest.dependencies);
      const dev = packageMatches(rule.match_package, manifest.devDependencies);
      for (const name of runtime) {
        add(manifest.scope, {
          kind: "dependency",
          detail: `${name} in ${manifest.path}`,
        });
      }
      if (runtime.length === 0) {
        for (const name of dev) {
          add(manifest.scope, {
            kind: "devDependency",
            detail: `${name} (dev) in ${manifest.path}`,
          });
        }
      }
    }
    return found;
  }

  if (rule.match_dir !== undefined) {
    const name = rule.match_dir;
    for (const dir of index.dirs) {
      const base = baseName(dir);
      if (name.startsWith(".") ? base.endsWith(name) : base === name) {
        add(parentDir(dir), { kind: "layout", detail: `${dir}/` });
      }
    }
    return found;
  }

  const pattern =
    rule.match_content === undefined
      ? undefined
      : new RegExp(rule.match_content);
  for (const file of index.files) {
    let scope: string | undefined;
    if (rule.path !== undefined) {
      scope = scopeForRulePath(file, rule.path);
    } else if (rule.match_ext !== undefined && file.endsWith(rule.match_ext)) {
      scope = parentDir(file);
    }
    if (scope === undefined) {
      continue;
    }
    if (!pattern) {
      add(scope, {
        kind: rule.path === undefined ? "layout" : "configFile",
        detail: file,
      });
      continue;
    }
    const content = index.contents.get(file);
    if (content !== undefined && pattern.test(content)) {
      add(scope, { kind: "content", detail: `${file} (content)` });
    }
  }
  return found;
}

/** Directories where a platform's rules match, with their evidence. */
function matchFramework(
  def: FrameworkDef,
  index: TreeIndex,
): Map<string, Signal[]> {
  const every = (def.every ?? []).map((rule) => matchRule(rule, def, index));
  const some = (def.some ?? []).map((rule) => matchRule(rule, def, index));
  let scopes: Set<string> | undefined;
  for (const matches of every) {
    const keys = new Set(matches.keys());
    scopes = scopes ? new Set([...scopes].filter((s) => keys.has(s))) : keys;
  }
  if (some.length > 0) {
    const someScopes = new Set(some.flatMap((matches) => [...matches.keys()]));
    scopes = scopes
      ? new Set([...scopes].filter((s) => someScopes.has(s)))
      : someScopes;
  }
  const excluded = new Set(
    (def.none ?? []).flatMap((rule) => [...matchRule(rule, def, index).keys()]),
  );
  const result = new Map<string, Signal[]>();
  for (const scope of scopes ?? []) {
    if (excluded.has(scope)) {
      continue;
    }
    result.set(
      scope,
      [...every, ...some].flatMap((matches) => matches.get(scope) ?? []),
    );
  }
  return result;
}

type RawCandidate = {
  readonly def: FrameworkDef;
  readonly scope: string;
  readonly signals: readonly Signal[];
};

/**
 * Whether another candidate makes this one redundant: one in the same
 * directory that supersedes it, or a cross-platform app above it that owns
 * its native shell (React Native's `ios/` and `android/` folders).
 */
function isSuperseded(
  candidate: RawCandidate,
  all: readonly RawCandidate[],
): boolean {
  return all.some(
    (other) =>
      other !== candidate &&
      (other.def.supersedes ?? []).includes(candidate.def.platform) &&
      (other.scope === candidate.scope ||
        (other.def.base_platform !== candidate.def.base_platform &&
          isAncestorOrSelf(other.scope, candidate.scope))),
  );
}

/**
 * The cross-platform app above this candidate, if one depends on its
 * framework and owns this directory as its native shell, such as
 * `android/app` under a React Native app.
 */
function shellOwner(
  candidate: RawCandidate,
  all: readonly RawCandidate[],
): RawCandidate | undefined {
  return all.find(
    (other) =>
      other.scope !== candidate.scope &&
      other.def.base_platform !== candidate.def.base_platform &&
      isAncestorOrSelf(other.scope, candidate.scope) &&
      (other.def.supersedes ?? []).includes(candidate.def.platform) &&
      other.signals.some((s) => s.kind === "dependency"),
  );
}

/**
 * Scorer features of a candidate. Calibration picks which families the
 * model uses; a feature the model has no weight for counts as 0.
 *
 * - Evidence: its signal kinds (`dependency`, `configFile`, ...), each kind
 *   per platform (`configFile@javascript-nextjs`), each matched rule
 *   (`sig:javascript-nextjs:file=next.config.js`), `superseded`,
 *   `fallback`, `alone` (a fallback with no framework candidate beside it;
 *   added by the caller), and `platform:<id>`.
 * - App or library, from the candidate's directory: manifest traits
 *   (`pkg:private`, `pkg:startScript`, ...), `workspaceRoot`,
 *   `workspaceMember`, `dependedOn`, `deployFile`, `entrypoint`, `gemspec`.
 */
function candidateFeatures(
  candidate: RawCandidate,
  superseded: boolean,
  index: TreeIndex,
): string[] {
  const { platform, base_platform } = candidate.def;
  const kinds = new Set<string>(candidate.signals.map((s) => s.kind));
  if (kinds.has("dependency")) {
    kinds.delete("devDependency");
  }
  const features = new Set<string>(kinds);
  for (const kind of kinds) {
    features.add(`${kind}@${platform}`);
  }
  for (const signal of candidate.signals) {
    features.add(`sig:${platform}:${signal.rule}`);
  }
  if (superseded) {
    features.add("superseded");
  }
  if (candidate.def.fallback) {
    features.add("fallback");
  }
  features.add(`platform:${platform}`);

  const scope = candidate.scope;
  for (const manifest of index.manifests) {
    if (manifest.scope !== scope || manifest.ecosystem !== base_platform) {
      continue;
    }
    for (const trait of manifest.traits ?? []) {
      features.add(trait === "workspaceRoot" ? trait : `pkg:${trait}`);
    }
  }
  if (index.workspace.roots.has(scope)) {
    features.add("workspaceRoot");
  }
  if (index.workspace.members.has(scope)) {
    features.add("workspaceMember");
  }
  if (index.workspace.dependedOn.has(scope)) {
    features.add("dependedOn");
  }
  for (const feature of index.dirFeatures.get(scope) ?? []) {
    features.add(feature);
  }
  return [...features].sort();
}

/** Package registry of each ecosystem, as the release registry prefixes package names. */
const REGISTRY_BY_ECOSYSTEM: Readonly<Record<string, string>> = {
  javascript: "npm",
  python: "pypi",
  ruby: "gem",
  php: "composer",
  dart: "pub",
  java: "maven",
  dotnet: "nuget",
};

/** Release registry names of the SDK packages that set up a platform. */
const SDK_PACKAGES = new Set(
  PLATFORM_SNAPSHOT.flatMap((p) => (p.package ? [p.package] : [])),
);

const GO_GITHUB_PREFIX = "github.com/";

/** The release registry name of a dependency, such as `npm:@sentry/node`. */
function registryName(ecosystem: string, dependency: string): string {
  if (ecosystem === "go") {
    // A Go module path, not a git remote.
    return dependency.startsWith(GO_GITHUB_PREFIX)
      ? `github:${dependency.slice(GO_GITHUB_PREFIX.length)}`
      : dependency;
  }
  return `${REGISTRY_BY_ECOSYSTEM[ecosystem] ?? ecosystem}:${dependency}`;
}

/** Sentry SDK packages that the manifests depend on. */
function sentrySdksIn(manifests: readonly ParsedManifest[]): string[] {
  const found = new Set<string>();
  for (const manifest of manifests) {
    for (const name of [
      ...manifest.dependencies,
      ...manifest.devDependencies,
    ]) {
      if (SDK_PACKAGES.has(registryName(manifest.ecosystem, name))) {
        found.add(name);
      }
    }
  }
  return [...found].sort();
}

function compareCandidates(a: PlatformCandidate, b: PlatformCandidate): number {
  return b.confidence - a.confidence || a.platform.localeCompare(b.platform);
}

/**
 * Detect the Sentry platforms of each app under a file source. Apps are the
 * directories where at least one candidate scores above the model's `low`
 * threshold (or any candidate, with `keepAll`), shallowest first.
 */
export async function detectPlatforms(
  source: FileSource,
  options: DetectOptions = {},
): Promise<DetectedApp[]> {
  const frameworks = options.frameworks ?? FRAMEWORKS;
  const scoring = options.model ?? PLATFORM_MODEL;
  const index = await buildIndex(source, frameworks);

  const raw: RawCandidate[] = [];
  for (const def of frameworks) {
    for (const [scope, signals] of matchFramework(def, index)) {
      raw.push({ def, scope, signals });
    }
  }

  // A native shell isn't an app of its own: drop its directory and the
  // ones between it and its owner, such as `android/` with its root
  // build.gradle.
  const shells = raw.flatMap((c) => {
    const owner = shellOwner(c, raw);
    return owner ? [{ shell: c.scope, owner: owner.scope }] : [];
  });
  const inShell = (scope: string) =>
    shells.some(
      ({ shell, owner }) =>
        scope !== owner &&
        isAncestorOrSelf(owner, scope) &&
        isAncestorOrSelf(scope, shell),
    );
  const byScope = new Map<string, PlatformCandidate[]>();
  for (const candidate of raw) {
    if (inShell(candidate.scope)) {
      continue;
    }
    const features = candidateFeatures(
      candidate,
      isSuperseded(candidate, raw),
      index,
    );
    // A bare-language fallback with no framework beside it: a plain Go or
    // Node app, or a library.
    if (
      candidate.def.fallback &&
      !raw.some((r) => r.scope === candidate.scope && !r.def.fallback)
    ) {
      features.push("alone");
    }
    const confidence = scoreFeatures(features, scoring);
    const level = levelOf(confidence, scoring);
    if (!(level || options.keepAll)) {
      continue;
    }
    const list = byScope.get(candidate.scope) ?? [];
    list.push({
      platform: candidate.def.platform,
      confidence,
      level: level ?? "low",
      evidence: [...new Set(candidate.signals.map((s) => s.detail))],
      features,
    });
    byScope.set(candidate.scope, list);
  }

  return [...byScope]
    .map(([path, candidates]) => ({
      path,
      candidates: candidates.sort(compareCandidates),
      platforms: selectPlatforms(candidates, scoring),
      sentrySdks: sentrySdksIn(index.manifests.filter((m) => m.scope === path)),
    }))
    .sort(
      (a, b) =>
        a.path.split("/").length - b.path.split("/").length ||
        a.path.localeCompare(b.path),
    );
}

/**
 * A {@link FileSource} over a local directory. Honors `.gitignore` and skips
 * the scanner's default build and dependency directories.
 */
export async function localFileSource(root: string): Promise<FileSource> {
  const files: string[] = [];
  for await (const entry of walkFiles({
    cwd: root,
    alwaysSkipDirs: [...SKIP_DIRS],
    classifyBinary: false,
    maxFileSize: Number.POSITIVE_INFINITY,
  })) {
    files.push(entry.relativePath);
  }
  return {
    files,
    async read(paths) {
      const entries = await mapBounded(
        [...paths],
        async (path) => {
          try {
            return [path, await readFile(join(root, path), "utf-8")] as const;
          } catch (error) {
            // A file that vanished or can't be read gives no signal.
            log.debug(`Skipping unreadable ${path}`, error);
            return;
          }
        },
        CONCURRENCY_LIMIT,
      );
      return new Map(entries.filter((entry) => entry !== undefined));
    },
  };
}
