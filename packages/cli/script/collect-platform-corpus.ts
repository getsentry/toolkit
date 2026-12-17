/**
 * Collect Platform Corpus
 *
 * Grows the auto-labeled part of the platform detection corpus
 * (`script/platform-corpus-auto.json`). It finds public repositories whose
 * manifests depend directly on a Sentry SDK and labels each manifest's
 * directory with the platforms of those SDKs. It also finds framework
 * libraries published to npm and PyPI and labels them with no platform.
 * Rows are pinned to the default branch's head commit.
 *
 * When an SDK serves a whole family of platforms, such as `@sentry/node`,
 * plain `sentry-sdk`, or `sentry-cocoa`, the row is marked `pending`: the
 * SDK doesn't say which platform it is, so a person picks the label, and
 * calibration leaves the row out until then. Rows already in the file are
 * kept as they are, so reviewed labels survive a rerun.
 *
 * Needs `gh` logged in; code search allows 10 requests a minute, so a full
 * run takes about half an hour. Search results are cached under
 * `node_modules/.cache/platform-corpus/`.
 *
 * Usage:
 *   pnpm run collect:platform-corpus                 # search, label, and write
 *   pnpm run collect:platform-corpus --search-only   # fill the search cache only
 *   pnpm run collect:platform-corpus --runtime-markers # only add marked runtimes to existing rows
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mapBounded } from "../src/lib/fan-out.js";
import { logger } from "../src/lib/logger.js";
import {
  type ParsedManifest,
  parseManifest,
} from "../src/lib/platform-detect/manifests.js";
import {
  type AutoCorpusApp,
  type CorpusApp,
  type CorpusRepo,
  readCorpus,
} from "./lib/platform-corpus.js";
import {
  DETECTABLE,
  type Label,
  labelManifest,
} from "./lib/platform-corpus-labels.js";
import {
  type CorpusQuery,
  corpusQueries,
  markerOf,
  markerQueries,
} from "./lib/platform-corpus-search.js";
import { CACHE_DIR, gitFileSource } from "./lib/platform-corpus-source.js";

const AUTO_PATH = "script/platform-corpus-auto.json";
const HUMAN_PATH = "script/platform-corpus.json";
const HITS_PATH = join(CACHE_DIR, "search-hits.json");
const META_PATH = join(CACHE_DIR, "repo-meta.json");
/** Code search allows 10 requests a minute. */
const SEARCH_INTERVAL_MS = 6500;
/** Most repositories of one query to look up, in search order */
const PER_QUERY_LOOKUPS = 200;
/** Most repositories one query adds, best-starred first */
const PER_QUERY_CAP = 120;
/** Fewest stars for a repository to count; keeps out copied tutorials */
const MIN_STARS = 3;
const FETCH_CONCURRENCY = 4;

const log = logger.withTag("collect");

/** Paths that hold examples, tests, or generated code rather than an app */
const EXCLUDED_PATH_RE =
  /(?:^|\/)(?:node_modules|vendor|examples?|samples?|demos?|tests?|__tests__|fixtures?|e2e|templates?|starters?|boilerplates?|playground|benchmarks?|datasets?|\.[^/]+)\//i;
/** Repository names of templates and tutorials */
/** Packages that wrap Sentry or logging for other packages */
const SENTRY_WRAPPER_RE =
  /sentry|telemetry|monitoring|observability|instrumentation|tracing|logger|logging/i;
/** More apps than this in one repository is a collection, not a codebase */
const MAX_APPS_PER_REPO = 20;
const EXCLUDED_REPO_RE =
  /template|boilerplate|starter|example|demo|tutorial|course|playground|sample|skeleton|scaffold|workshop|learn/i;

type Hit = {
  readonly query: string;
  readonly repo: string;
  readonly path: string;
};

type SearchCache = { done: string[]; hits: Hit[] };

function gh(args: readonly string[]): string {
  return execFileSync("gh", ["api", ...args], {
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Run corpus queries, resuming from the cache. */
async function search(queries: readonly CorpusQuery[]): Promise<Hit[]> {
  const cache: SearchCache = existsSync(HITS_PATH)
    ? (JSON.parse(await readFile(HITS_PATH, "utf-8")) as SearchCache)
    : { done: [], hits: [] };
  for (const query of queries) {
    if (cache.done.includes(query.q)) {
      continue;
    }
    log.info(`Searching ${query.q}`);
    for (let page = 1; page <= query.pages; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- code search is rate limited to 10 requests a minute
      await sleep(SEARCH_INTERVAL_MS);
      let items: {
        path: string;
        repository: { full_name: string; fork: boolean };
      }[];
      try {
        items = (
          JSON.parse(
            gh([
              "-X",
              "GET",
              "search/code",
              "-f",
              `q=${query.q}`,
              "-f",
              "per_page=100",
              "-f",
              `page=${page}`,
            ]),
          ) as { items: typeof items }
        ).items;
      } catch (error) {
        // Secondary rate limits and the 1000-result cap end a query early.
        log.warn(`Stopped ${query.q} at page ${page}`, error);
        // oxlint-disable-next-line no-await-in-loop -- back off before the next query
        await sleep(60_000);
        break;
      }
      for (const item of items) {
        if (!item.repository.fork) {
          cache.hits.push({
            query: query.q,
            repo: item.repository.full_name,
            path: item.path,
          });
        }
      }
      if (items.length < 100) {
        break;
      }
    }
    cache.done.push(query.q);
    // oxlint-disable-next-line no-await-in-loop -- save progress after each query so a rerun resumes
    await writeFile(HITS_PATH, JSON.stringify(cache));
  }
  const asked = new Set(queries.map((query) => query.q));
  return cache.hits.filter((hit) => asked.has(hit.query));
}

/**
 * Add the runtime a marker hit names to the auto-labeled app that holds the
 * hit: the deepest app directory above it that has the marker's framework.
 */
function applyRuntimeMarkers(
  repos: readonly CorpusRepo[],
  hits: readonly Hit[],
): CorpusRepo[] {
  const byRepo = new Map<string, Hit[]>();
  for (const hit of hits) {
    if (!EXCLUDED_PATH_RE.test(hit.path)) {
      byRepo.set(hit.repo, [...(byRepo.get(hit.repo) ?? []), hit]);
    }
  }
  let added = 0;
  const result = repos.map((entry) => {
    const runtimes = new Map<CorpusApp, Set<string>>();
    for (const hit of byRepo.get(entry.repo) ?? []) {
      const marker = markerOf(hit.query);
      const holder =
        marker &&
        entry.apps
          .filter(
            (app) =>
              app.source === "auto" &&
              app.platforms.includes(marker.framework) &&
              (app.path === "" || hit.path.startsWith(`${app.path}/`)),
          )
          .sort((x, y) => y.path.length - x.path.length)[0];
      if (marker && holder && !holder.platforms.includes(marker.runtime)) {
        runtimes.set(
          holder,
          (runtimes.get(holder) ?? new Set()).add(marker.runtime),
        );
      }
    }
    added += runtimes.size;
    return {
      ...entry,
      apps: entry.apps.map((app) => {
        const extra = runtimes.get(app);
        return extra
          ? { ...app, platforms: [...app.platforms, ...extra].sort() }
          : app;
      }),
    };
  });
  log.info(`Runtime markers added a runtime to ${added} apps`);
  return result;
}

type RepoMeta = {
  readonly sha: string;
  readonly stars: number;
};

/** Default-branch head and stars of each repository, skipping forks, templates, and archives; cached on disk. */
/** The `data` of a GraphQL answer that has errors, if it has one. */
function graphqlData(
  out: string | undefined,
): Record<string, unknown> | undefined {
  try {
    return out
      ? (JSON.parse(out) as { data?: Record<string, unknown> }).data
      : undefined;
  } catch {
    return;
  }
}

async function repoMeta(
  repos: readonly string[],
): Promise<Map<string, RepoMeta>> {
  const cache: Record<string, RepoMeta | null> = existsSync(META_PATH)
    ? (JSON.parse(await readFile(META_PATH, "utf-8")) as Record<
        string,
        RepoMeta | null
      >)
    : {};
  const missing = repos.filter((r) => !(r in cache));
  const batches: string[][] = [];
  for (let i = 0; i < missing.length; i += 40) {
    batches.push(missing.slice(i, i + 40));
  }
  log.info(`Looking up ${missing.length} repositories`);
  await mapBounded(
    batches,
    async (batch) => {
      const fields = batch
        .map((repo, k) => {
          const [owner, name] = repo.split("/");
          return `r${k}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { isFork isTemplate isArchived stargazerCount defaultBranchRef { target { oid } } }`;
        })
        .join("\n");
      let data: Record<string, unknown> | undefined;
      try {
        data = (
          JSON.parse(gh(["graphql", "-f", `query={${fields}}`])) as {
            data: Record<string, unknown>;
          }
        ).data;
      } catch (error) {
        // Renamed or deleted repositories fail their alias; the rest still answer.
        data = graphqlData((error as { stdout?: string }).stdout);
      }
      if (!data) {
        // The whole batch failed, such as on a rate limit: cache nothing, so
        // a rerun looks these repositories up again.
        log.warn(`Lookup of ${batch.length} repositories failed`);
        return;
      }
      for (const [k, repo] of batch.entries()) {
        const r = data[`r${k}`] as
          | {
              isFork: boolean;
              isTemplate: boolean;
              isArchived: boolean;
              stargazerCount: number;
              defaultBranchRef: { target: { oid: string } } | null;
            }
          | null
          | undefined;
        cache[repo] =
          r?.defaultBranchRef && !r.isFork && !r.isTemplate && !r.isArchived
            ? { sha: r.defaultBranchRef.target.oid, stars: r.stargazerCount }
            : null;
      }
    },
    4,
  );
  await writeFile(META_PATH, JSON.stringify(cache));
  return new Map(
    repos.flatMap((r) => {
      const meta = cache[r];
      return meta ? [[r, meta] as const] : [];
    }),
  );
}

/** Hits from real app paths of repositories that aren't templates, at most {@link PER_QUERY_LOOKUPS} repositories a query, in search order. */
function plausibleHits(hits: readonly Hit[], skip: ReadonlySet<string>): Hit[] {
  const reposByQuery = new Map<string, Set<string>>();
  return hits.filter((hit) => {
    const [owner, name] = hit.repo.split("/");
    if (
      skip.has(hit.repo) ||
      owner === "getsentry" ||
      EXCLUDED_REPO_RE.test(name ?? "") ||
      EXCLUDED_PATH_RE.test(hit.path)
    ) {
      return false;
    }
    const repos = reposByQuery.get(hit.query) ?? new Set<string>();
    reposByQuery.set(hit.query, repos);
    if (!repos.has(hit.repo) && repos.size >= PER_QUERY_LOOKUPS) {
      return false;
    }
    repos.add(hit.repo);
    return true;
  });
}

/** Hits worth labeling: a few stars, capped per query, best-starred first. */
function selectHits(
  hits: readonly Hit[],
  meta: ReadonlyMap<string, RepoMeta>,
): Hit[] {
  const byQuery = new Map<string, Hit[]>();
  const seen = new Set<string>();
  for (const hit of hits) {
    const key = `${hit.repo}\u0000${hit.path}`;
    if (seen.has(key) || (meta.get(hit.repo)?.stars ?? 0) < MIN_STARS) {
      continue;
    }
    seen.add(key);
    byQuery.set(hit.query, [...(byQuery.get(hit.query) ?? []), hit]);
  }
  const selected: Hit[] = [];
  for (const list of byQuery.values()) {
    const repos = [...new Set(list.map((h) => h.repo))]
      .sort((a, b) => (meta.get(b)?.stars ?? 0) - (meta.get(a)?.stars ?? 0))
      .slice(0, PER_QUERY_CAP);
    const keep = new Set(repos);
    selected.push(...list.filter((h) => keep.has(h.repo)));
  }
  return selected;
}

/** Nearest directory at or above `dir` that holds `name`. */
function nearestWith(
  files: ReadonlySet<string>,
  dir: string,
  name: string,
): string | undefined {
  let current = dir;
  for (;;) {
    if (files.has(current ? `${current}/${name}` : name)) {
      return current;
    }
    if (current === "") {
      return;
    }
    const slash = current.lastIndexOf("/");
    current = slash === -1 ? "" : current.slice(0, slash);
  }
}

function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

/**
 * Check a label against the directory it lands on. The SDK names the
 * platform; these checks catch an SDK reference outside the app itself.
 */
function checkLayout(
  label: Label,
  manifest: ParsedManifest,
  files: ReadonlySet<string>,
): Label | "skip" {
  const dir = manifest.scope ? `${manifest.scope}/` : "";
  const has = (path: string) => files.has(`${dir}${path}`);
  const hasDir = (name: string) =>
    [...files].some((f) => f.startsWith(`${dir}${name}/`));
  // A root build.gradle that only puts Sentry's Gradle plugin on the
  // classpath isn't the Android app module.
  if (
    label.platforms.includes("android") &&
    !(has("src/main/AndroidManifest.xml") || has("AndroidManifest.xml"))
  ) {
    return "skip";
  }
  // A composer library or Symfony bundle that wraps Sentry isn't an app.
  if (manifest.ecosystem === "php" && manifest.traits?.has("exports")) {
    return "skip";
  }
  // Committed native folders make an Expo app bare React Native, as the
  // Expo rule's `none` list has it.
  if (
    label.platforms.includes("expo") &&
    (hasDir("ios") || hasDir("android"))
  ) {
    return {
      ...label,
      platforms: label.platforms.map((p) =>
        p === "expo" ? "react-native" : p,
      ),
    };
  }
  // Sentry.AspNetCore in a class library: a person decides what it is.
  if (
    label.platforms.includes("dotnet-aspnetcore") &&
    !manifest.dependencies.has("sdk:Microsoft.NET.Sdk.Web")
  ) {
    return { ...label, pending: true };
  }
  return label;
}

/** Label every hit directory of one repository. */
async function labelRepo(
  repo: string,
  sha: string,
  hits: readonly Hit[],
): Promise<AutoCorpusApp[]> {
  const source = gitFileSource(repo, sha);
  const files = new Set(source.files);
  const targets = new Map<
    string,
    { manifest: string; go?: string | undefined; apple?: boolean }
  >();
  for (const hit of hits) {
    if (!files.has(hit.path)) {
      continue;
    }
    const base = hit.path.slice(hit.path.lastIndexOf("/") + 1);
    if (hit.path.endsWith(".go")) {
      const dir = nearestWith(files, dirOf(hit.path), "go.mod");
      const integration = /sentry-go\/(\w+)/.exec(hit.query)?.[1];
      if (dir !== undefined) {
        targets.set(dir, {
          manifest: dir ? `${dir}/go.mod` : "go.mod",
          go: integration,
        });
      }
    } else if (base === "Podfile" || base === "Package.swift") {
      targets.set(dirOf(hit.path), { manifest: hit.path, apple: true });
    } else if (!targets.has(dirOf(hit.path))) {
      targets.set(dirOf(hit.path), { manifest: hit.path });
    }
  }
  const contents = await source.read(
    [...targets.values()].map((t) => t.manifest),
  );
  const apps: AutoCorpusApp[] = [];
  for (const [path, target] of targets) {
    const content = contents.get(target.manifest) ?? "";
    if (target.apple) {
      if (/sentry/i.test(content)) {
        apps.push({
          path,
          platforms: ["apple"],
          source: "pending",
          sdks: ["sentry-cocoa"],
        });
      }
      continue;
    }
    const manifest = parseManifest(target.manifest, content);
    const label = manifest && labelManifest(manifest, content, target.go);
    if (
      !label ||
      SENTRY_WRAPPER_RE.test(`${manifest.scope}/${manifest.name ?? ""}`)
    ) {
      continue;
    }
    const verdict = checkLayout(label, manifest, files);
    if (verdict === "skip") {
      continue;
    }
    const undetectable = verdict.platforms.filter(
      (p) => !verdict.pending && !DETECTABLE.has(p),
    );
    if (undetectable.length > 0) {
      log.debug(`${repo}/${path}: no rule detects ${undetectable.join(", ")}`);
      continue;
    }
    if (apps.some((app) => app.path === manifest.scope)) {
      continue;
    }
    apps.push({
      path: manifest.scope,
      platforms: verdict.platforms,
      source: verdict.pending ? "pending" : "auto",
      sdks: label.sdks,
    });
  }
  return apps.length > MAX_APPS_PER_REPO
    ? []
    : apps.sort((a, b) => a.path.localeCompare(b.path));
}

/** npm keywords of framework libraries, and the framework each must depend on */
const NPM_LIBRARY_KEYWORDS: readonly [keyword: string, framework: string][] = [
  ["express-middleware", "express"],
  ["koa-middleware", "koa"],
  ["fastify-plugin", "fastify"],
  ["hono", "hono"],
  ["nestjs", "@nestjs/core"],
  ["react-component", "react"],
  ["vue-component", "vue"],
  ["svelte", "svelte"],
  ["angular", "@angular/core"],
  ["nextjs", "next"],
  ["nuxt-module", "nuxt"],
  ["astro-integration", "astro"],
  ["react-native-component", "react-native"],
];

type LibraryHit = {
  readonly repo: string;
  readonly path: string;
  readonly name: string;
  readonly framework: string;
};

function githubRepo(url: string | undefined): string | undefined {
  const match =
    /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?]|$)/.exec(url ?? "");
  return match ? `${match[1]}/${match[2]}` : undefined;
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url);
  return response.ok ? await response.json() : undefined;
}

/** Framework libraries published to npm, from keyword search. */
async function npmLibraries(): Promise<LibraryHit[]> {
  const found: LibraryHit[] = [];
  for (const [keyword, framework] of NPM_LIBRARY_KEYWORDS) {
    // oxlint-disable-next-line no-await-in-loop -- one keyword at a time keeps the registry happy
    const result = (await fetchJson(
      `https://registry.npmjs.org/-/v1/search?text=keywords:${keyword}&size=100&popularity=1.0`,
    )) as { objects?: { package: { name: string } }[] } | undefined;
    const names = (result?.objects ?? []).map((o) => o.package.name);
    // oxlint-disable-next-line no-await-in-loop -- bounded fan-out per keyword
    const metas = await mapBounded(
      names,
      async (name) =>
        (await fetchJson(`https://registry.npmjs.org/${name}/latest`)) as
          | {
              dependencies?: Record<string, string>;
              devDependencies?: Record<string, string>;
              peerDependencies?: Record<string, string>;
              repository?: string | { url?: string; directory?: string };
            }
          | undefined,
      8,
    );
    for (const [i, meta] of metas.entries()) {
      const name = names[i];
      // Framework extensions often name the framework only as a peer.
      const deps = {
        ...meta?.dependencies,
        ...meta?.devDependencies,
        ...meta?.peerDependencies,
      };
      const repoField = meta?.repository;
      const repo = githubRepo(
        typeof repoField === "string" ? repoField : repoField?.url,
      );
      if (name && repo && deps[framework] !== undefined) {
        const directory =
          typeof repoField === "object" ? (repoField.directory ?? "") : "";
        found.push({
          repo,
          path: directory.replace(/^\.?\/|\/$/g, ""),
          name,
          framework,
        });
      }
    }
  }
  return found;
}

/** Framework extensions on PyPI: `django-*`, `flask-*`, and `fastapi-*` among the most downloaded packages. */
async function pypiLibraries(): Promise<LibraryHit[]> {
  const top = (await fetchJson(
    "https://hugovk.github.io/top-pypi-packages/top-pypi-packages.min.json",
  )) as { rows?: { project: string }[] } | undefined;
  const names = (top?.rows ?? [])
    .map((r) => r.project)
    .filter((n) => /^(?:django|flask|fastapi)-/.test(n))
    .slice(0, 300);
  const metas = await mapBounded(
    names,
    async (name) =>
      (await fetchJson(`https://pypi.org/pypi/${name}/json`)) as
        | {
            info?: {
              project_urls?: Record<string, string> | null;
              home_page?: string | null;
            };
          }
        | undefined,
    8,
  );
  const found: LibraryHit[] = [];
  for (const [i, meta] of metas.entries()) {
    const name = names[i] ?? "";
    const urls = [
      ...Object.values(meta?.info?.project_urls ?? {}),
      meta?.info?.home_page ?? "",
    ];
    const repo = urls.map(githubRepo).find(Boolean);
    if (repo) {
      found.push({ repo, path: "", name, framework: name.split("-")[0] ?? "" });
    }
  }
  return found;
}

/** Confirm a library hit: its manifest exists, depends on the framework, and has no Sentry SDK. */
async function labelLibrary(
  hit: LibraryHit,
  sha: string,
): Promise<AutoCorpusApp | undefined> {
  const source = gitFileSource(hit.repo, sha);
  const candidates = [
    "package.json",
    "pyproject.toml",
    "setup.py",
    "setup.cfg",
    "requirements.txt",
  ]
    .map((f) => (hit.path ? `${hit.path}/${f}` : f))
    .filter((f) => source.files.includes(f));
  const contents = [...(await source.read(candidates))].map(
    ([path, content]) => ({
      path,
      content,
      manifest: parseManifest(path, content),
    }),
  );
  // A package that sets up Sentry itself may be an app; leave it out. No
  // parser reads setup.py, so its text is checked instead.
  const setsUpSentry = contents.some(({ path, content, manifest }) =>
    manifest
      ? labelManifest(manifest, content, undefined) !== undefined
      : path.endsWith("setup.py") && /sentry[-_]sdk/i.test(content),
  );
  const dependsOnFramework = contents.some(({ path, content, manifest }) =>
    manifest
      ? manifest.dependencies.has(hit.framework) ||
        manifest.devDependencies.has(hit.framework)
      : path.endsWith("setup.py") &&
        new RegExp(`["']${hit.framework}`, "i").test(content),
  );
  return dependsOnFramework && !setsUpSentry
    ? { path: hit.path, platforms: [], source: "auto", sdks: [] }
    : undefined;
}

async function writeCorpus(repos: readonly CorpusRepo[]): Promise<void> {
  const sorted = [...repos].sort((a, b) => a.repo.localeCompare(b.repo));
  await writeFile(AUTO_PATH, `${JSON.stringify({ repos: sorted }, null, 2)}\n`);
  log.info(`Wrote ${sorted.length} repositories to ${AUTO_PATH}`);
}

mkdirSync(CACHE_DIR, { recursive: true });
const human = await readCorpus(HUMAN_PATH);
const existing = existsSync(AUTO_PATH) ? await readCorpus(AUTO_PATH) : [];
const skip = new Set([...human, ...existing].map((r) => r.repo));

const searched = await search(
  process.argv.includes("--runtime-markers")
    ? markerQueries()
    : corpusQueries(),
);
const markerHits = searched.filter((hit) => markerOf(hit.query));
if (process.argv.includes("--runtime-markers")) {
  // Only refresh runtimes on the existing rows.
  await writeCorpus(applyRuntimeMarkers(existing, markerHits));
  process.exit(0);
}
const hits = plausibleHits(
  searched.filter((hit) => !markerOf(hit.query)),
  skip,
);
log.info(`${hits.length} search hits`);
if (process.argv.includes("--search-only")) {
  process.exit(0);
}
const meta = await repoMeta([...new Set(hits.map((h) => h.repo))]);
const selected = selectHits(hits, meta);
const byRepo = new Map<string, Hit[]>();
for (const hit of selected) {
  byRepo.set(hit.repo, [...(byRepo.get(hit.repo) ?? []), hit]);
}
log.info(`Labeling ${byRepo.size} repositories`);
let labeledCount = 0;
const labeled = await mapBounded(
  [...byRepo],
  async ([repo, repoHits]): Promise<CorpusRepo | undefined> => {
    labeledCount += 1;
    if (labeledCount % 100 === 0) {
      log.info(`Labeled ${labeledCount} of ${byRepo.size}`);
    }
    const sha = meta.get(repo)?.sha ?? "";
    try {
      const apps = await labelRepo(repo, sha, repoHits);
      return apps.length > 0 ? { repo, sha, apps } : undefined;
    } catch (error) {
      log.warn(`Skipping ${repo}`, error);
      return;
    }
  },
  FETCH_CONCURRENCY,
);

const libraryHits = [
  ...(await npmLibraries()),
  ...(await pypiLibraries()),
].filter((h) => !(skip.has(h.repo) || byRepo.has(h.repo)));
const libraryMeta = await repoMeta([
  ...new Set(libraryHits.map((h) => h.repo)),
]);
log.info(`Checking ${libraryHits.length} libraries`);
const libraries = await mapBounded(
  libraryHits.filter((h) => libraryMeta.has(h.repo)),
  async (hit): Promise<CorpusRepo | undefined> => {
    const sha = libraryMeta.get(hit.repo)?.sha ?? "";
    try {
      const app = await labelLibrary(hit, sha);
      return app ? { repo: hit.repo, sha, apps: [app] } : undefined;
    } catch (error) {
      log.warn(`Skipping ${hit.repo}`, error);
      return;
    }
  },
  FETCH_CONCURRENCY,
);

const merged = new Map(existing.map((r) => [r.repo, r]));
for (const entry of [...labeled, ...libraries]) {
  if (entry && !merged.has(entry.repo)) {
    merged.set(entry.repo, entry);
  }
}
await writeCorpus(applyRuntimeMarkers([...merged.values()], markerHits));
