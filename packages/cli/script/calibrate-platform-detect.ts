/**
 * Calibrate Platform Detection
 *
 * Fits the scorer of `sentry platform detect` on a corpus of public
 * repositories whose Sentry platforms are known
 * (`script/platform-corpus.json`, pinned to commits), writes the model to
 * `src/lib/platform-detect/model.json`, and prints cross-validated precision
 * and recall per platform as Markdown.
 *
 * Each repository is fetched once into a blobless git clone under
 * `node_modules/.cache/platform-corpus/`; detection then reads its tree and
 * fetches only the manifests and config files its rules need.
 *
 * Usage:
 *   pnpm run calibrate:platform-detect            # fit, write the model, print the report
 *   pnpm run calibrate:platform-detect --dry-run  # print the report only
 *   pnpm run calibrate:platform-detect --audit    # also compare feature families, bootstrap the weights, and ablate each rule
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mapBounded } from "../src/lib/fan-out.js";
import { logger } from "../src/lib/logger.js";
import {
  detectPlatforms,
  type FileSource,
  type FrameworkDef,
  FRAMEWORKS,
  type PlatformCandidate,
} from "../src/lib/platform-detect/detect.js";
import type { PlatformModel } from "../src/lib/platform-detect/scorer.js";
import { PLATFORM_SNAPSHOT } from "../src/lib/platform-snapshot.js";
import {
  bootstrapWeights,
  chooseThresholds,
  countAt,
  countsByPlatform,
  crossValidate,
  fitLogistic,
  logLoss,
  type Prediction,
  precision,
  precisionRecallCurve,
  recall,
  type Sample,
  topOneAccuracy,
} from "./lib/platform-calibration.js";

const CORPUS_PATH = "script/platform-corpus.json";
const MODEL_PATH = "src/lib/platform-detect/model.json";
const CACHE_DIR = "node_modules/.cache/platform-corpus";
const FETCH_CONCURRENCY = 4;

/** A corpus repository and its labeled apps. */
type CorpusRepo = {
  /** `owner/name` on GitHub */
  readonly repo: string;
  /** Commit the labels describe */
  readonly sha: string;
  readonly apps: readonly {
    /** App directory ('' = root) */
    readonly path: string;
    /** Sentry platform IDs of the app */
    readonly platforms: readonly string[];
  }[];
};

const log = logger.withTag("calibrate");

function git(cwd: string, args: string[], input?: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf-8",
    input,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

/**
 * A {@link FileSource} over a pinned commit of a GitHub repository, from a
 * blobless clone: the tree is local, and blobs are fetched in one batch per
 * read.
 */
function gitFileSource(repo: string, sha: string): FileSource {
  const dir = join(CACHE_DIR, repo.replace("/", "__"));
  if (!existsSync(join(dir, ".git"))) {
    mkdirSync(dir, { recursive: true });
    git(dir, ["init", "-q"]);
    git(dir, ["remote", "add", "origin", `https://github.com/${repo}`]);
    git(dir, ["config", "remote.origin.promisor", "true"]);
    git(dir, ["config", "remote.origin.partialclonefilter", "blob:none"]);
  }
  try {
    git(dir, ["cat-file", "-e", `${sha}^{tree}`]);
  } catch {
    git(dir, [
      "fetch",
      "-q",
      "--depth",
      "1",
      "--filter=blob:none",
      "origin",
      sha,
    ]);
  }
  const blobs = new Map<string, string>();
  for (const line of git(dir, ["ls-tree", "-r", "-z", sha]).split("\0")) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
    if (match?.[1] && match[2]) {
      blobs.set(match[2], match[1]);
    }
  }
  return {
    files: [...blobs.keys()],
    async read(paths) {
      const oids = paths.flatMap((p) => blobs.get(p) ?? []);
      if (oids.length > 0) {
        git(
          dir,
          [
            "-c",
            "fetch.negotiationAlgorithm=noop",
            "fetch",
            "-q",
            "origin",
            "--no-tags",
            "--no-write-fetch-head",
            "--recurse-submodules=no",
            "--filter=blob:none",
            "--stdin",
          ],
          `${oids.join("\n")}\n`,
        );
      }
      const contents = new Map<string, string>();
      for (const path of paths) {
        const oid = blobs.get(path);
        if (oid) {
          contents.set(path, git(dir, ["cat-file", "blob", oid]));
        }
      }
      return contents;
    },
  };
}

/** A model that scores every candidate 0.5, so detection keeps them all. */
const NEUTRAL_MODEL: PlatformModel = {
  version: 1,
  bias: 0,
  weights: {},
  thresholds: { high: 1, medium: 1, low: 0 },
};

function validateCorpus(corpus: readonly CorpusRepo[]): void {
  const known = new Set(PLATFORM_SNAPSHOT.map((p) => p.platform));
  const detectable = new Set(FRAMEWORKS.map((f) => f.platform));
  for (const { repo, apps } of corpus) {
    for (const app of apps) {
      for (const platform of app.platforms) {
        if (!known.has(platform)) {
          throw new Error(`${repo}/${app.path}: unknown platform ${platform}`);
        }
        if (!detectable.has(platform)) {
          log.warn(`${repo}/${app.path}: no rule detects ${platform}`);
        }
      }
    }
  }
}

/**
 * Feature families the scorer can use (see `candidateFeatures` in
 * detect.ts). The model fits only {@link MODEL_FAMILIES}; `--audit`
 * compares the combinations.
 */
const APP_FEATURES = new Set([
  "workspaceRoot",
  "workspaceMember",
  "dependedOn",
  "deployFile",
  "entrypoint",
  "gemspec",
]);
const FAMILIES: Readonly<Record<string, (feature: string) => boolean>> = {
  evidence: (f) =>
    !(f.includes("@") || f.startsWith("sig:") || f.startsWith("pkg:")) &&
    !APP_FEATURES.has(f),
  app: (f) => f.startsWith("pkg:") || APP_FEATURES.has(f),
  kindByPlatform: (f) => f.includes("@"),
  rules: (f) => f.startsWith("sig:"),
};
const MODEL_FAMILIES = ["evidence", "app", "kindByPlatform", "rules"];

function withFamilies(
  samples: readonly Sample[],
  families: readonly string[],
): Sample[] {
  const keep = families.map((name) => FAMILIES[name] ?? (() => false));
  return samples.map((s) => ({
    ...s,
    features: s.features.filter((f) => keep.some((k) => k(f))),
  }));
}

/** Repositories read once and kept in memory, so `--audit` can rerun detection. */
const sources = new Map<string, FileSource>();

function cachedSource(repo: string, sha: string): FileSource {
  const key = `${repo}@${sha}`;
  const existing = sources.get(key);
  if (existing) {
    return existing;
  }
  const inner = gitFileSource(repo, sha);
  const read = new Map<string, string>();
  const source: FileSource = {
    files: inner.files,
    async read(paths) {
      const missing = paths.filter((p) => !read.has(p));
      if (missing.length > 0) {
        for (const [path, content] of await inner.read(missing)) {
          read.set(path, content);
        }
      }
      return new Map(
        paths.flatMap((p) => {
          const content = read.get(p);
          return content === undefined ? [] : [[p, content] as const];
        }),
      );
    },
  };
  sources.set(key, source);
  return source;
}

type Collected = {
  samples: Sample[];
  missed: Map<string, number>;
  missedApps: string[];
};

/** Detection results of one corpus repository. */
type RepoResult = {
  /** Every platform detected anywhere in the repository */
  readonly platforms: ReadonlySet<string>;
  readonly apps: readonly {
    readonly app: CorpusRepo["apps"][number];
    readonly candidates: readonly PlatformCandidate[];
  }[];
};

async function detectRepos(
  repos: readonly CorpusRepo[],
  frameworks: readonly FrameworkDef[],
  quiet: boolean,
): Promise<Map<string, RepoResult>> {
  const results = await mapBounded(
    repos,
    async ({ repo, sha, apps }) => {
      if (!quiet) {
        log.info(`Detecting ${repo}`);
      }
      const detected = await detectPlatforms(cachedSource(repo, sha), {
        frameworks,
        model: NEUTRAL_MODEL,
        keepAll: true,
      });
      const result: RepoResult = {
        platforms: new Set(
          detected.flatMap((d) => d.candidates.map((c) => c.platform)),
        ),
        apps: apps.map((app) => ({
          app,
          candidates:
            detected.find((d) => d.path === app.path)?.candidates ?? [],
        })),
      };
      return [repo, result] as const;
    },
    FETCH_CONCURRENCY,
  );
  return new Map(results);
}

function toSamples(results: ReadonlyMap<string, RepoResult>): Collected {
  const samples: Sample[] = [];
  const missed = new Map<string, number>();
  const missedApps: string[] = [];
  for (const [repo, result] of results) {
    for (const { app, candidates } of result.apps) {
      const found = new Set(candidates.map((c) => c.platform));
      for (const platform of app.platforms) {
        if (!found.has(platform)) {
          missed.set(platform, (missed.get(platform) ?? 0) + 1);
          missedApps.push(`${repo}/${app.path} (${platform})`);
        }
      }
      for (const candidate of candidates) {
        samples.push({
          group: repo,
          app: app.path,
          platform: candidate.platform,
          features: candidate.features,
          label: app.platforms.includes(candidate.platform),
        });
      }
    }
  }
  return { samples, missed, missedApps };
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/** Cross-validated quality of one sample set, for comparisons. */
type Evaluation = {
  predictions: Prediction[];
  topOne: number;
  logLoss: number;
  /** Labeled libraries whose most likely candidate stays below 0.5 */
  librariesRejected: number;
};

function evaluate(
  collected: Collected,
  families: readonly string[],
  appCount: number,
): Evaluation {
  const predictions = crossValidate(withFamilies(collected.samples, families));
  const libraries = new Map<string, number>();
  const libraryKeys = new Set(
    corpus.flatMap((r) =>
      r.apps
        .filter((a) => a.platforms.length === 0)
        .map((a) => `${r.repo}\u0000${a.path}`),
    ),
  );
  for (const p of predictions) {
    const key = `${p.group}\u0000${p.app}`;
    if (libraryKeys.has(key)) {
      libraries.set(key, Math.max(libraries.get(key) ?? 0, p.probability));
    }
  }
  const rejected =
    libraryKeys.size -
    [...libraries.values()].filter((probability) => probability >= 0.5).length;
  return {
    predictions,
    topOne: topOneAccuracy(predictions, appCount),
    logLoss: logLoss(predictions),
    librariesRejected: libraryKeys.size === 0 ? 1 : rejected / libraryKeys.size,
  };
}

function describe(evaluation: Evaluation): string {
  return `top-1 ${percent(evaluation.topOne)}, log loss ${evaluation.logLoss.toFixed(3)}, libraries rejected ${percent(evaluation.librariesRejected)}`;
}

/** Rules with one entry, or the `supersedes` list, taken out, for the audit. */
function* ablations(
  frameworks: readonly FrameworkDef[],
  platforms: ReadonlySet<string>,
): Generator<{
  name: string;
  platform: string;
  /** Whether the change can add matches, so every repository must rerun */
  widens: boolean;
  frameworks: FrameworkDef[];
}> {
  for (const [i, def] of frameworks.entries()) {
    if (!platforms.has(def.platform)) {
      continue;
    }
    const replace = (next: FrameworkDef) =>
      frameworks.map((d, j) => (j === i ? next : d));
    for (const list of ["every", "some", "none"] as const) {
      const rules = def[list] ?? [];
      for (const [k, rule] of rules.entries()) {
        const rest = rules.filter((_, m) => m !== k);
        if (
          list !== "none" &&
          (def.every ?? []).length + (def.some ?? []).length <= 1
        ) {
          continue;
        }
        yield {
          name: `${def.platform} ${list} ${JSON.stringify(rule)}`,
          platform: def.platform,
          widens: list !== "some",
          frameworks: replace({ ...def, [list]: rest }),
        };
      }
    }
    if ((def.supersedes ?? []).length > 0) {
      yield {
        name: `${def.platform} supersedes ${JSON.stringify(def.supersedes)}`,
        platform: def.platform,
        widens: false,
        frameworks: replace({ ...def, supersedes: [] }),
      };
    }
  }
}

const dryRun = process.argv.includes("--dry-run");
const audit = process.argv.includes("--audit");
const corpus = (
  JSON.parse(await readFile(CORPUS_PATH, "utf-8")) as {
    repos: CorpusRepo[];
  }
).repos;
validateCorpus(corpus);
mkdirSync(CACHE_DIR, { recursive: true });

const baseline = await detectRepos(corpus, FRAMEWORKS, false);
const collected = toSamples(baseline);
const { missed, missedApps } = collected;
const totalMissed = [...missed.values()].reduce((a, b) => a + b, 0);
const appCount = corpus.reduce((n, r) => n + r.apps.length, 0);
const platformAppCount = corpus.reduce(
  (n, r) => n + r.apps.filter((a) => a.platforms.length > 0).length,
  0,
);

const samples = withFamilies(collected.samples, MODEL_FAMILIES);
const evaluation = evaluate(collected, MODEL_FAMILIES, platformAppCount);
const { predictions } = evaluation;
const thresholds = chooseThresholds(predictions, totalMissed);
const model: PlatformModel = {
  version: 1,
  ...fitLogistic(samples),
  thresholds,
};

const overall = countAt(predictions, thresholds.medium, totalMissed);
const curve = precisionRecallCurve(
  predictions,
  [0.2, 0.3, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.8, 0.9],
  totalMissed,
);
const lines = [
  `Corpus: ${corpus.length} repositories, ${appCount} labeled directories ` +
    `(${appCount - platformAppCount} of them libraries with no platform), ${samples.length} candidates.`,
  `Leave-one-repository-out: the top candidate is right in ${percent(evaluation.topOne)} of apps; ` +
    `${percent(evaluation.librariesRejected)} of libraries score below 0.5 on every platform.`,
  `At the medium threshold (${thresholds.medium}): precision ${percent(precision(overall))}, recall ${percent(recall(overall))}.`,
  "",
  "| Platform | Labeled | Precision | Recall |",
  "| --- | ---: | ---: | ---: |",
  ...[...countsByPlatform(predictions, thresholds.medium, missed)].map(
    ([platform, counts]) => {
      const labeled = counts.tp + counts.fn;
      const predicted = counts.tp + counts.fp;
      const p = predicted === 0 ? "—" : percent(precision(counts));
      const r = labeled === 0 ? "—" : percent(recall(counts));
      return `| ${platform} | ${labeled} | ${p} | ${r} |`;
    },
  ),
  "",
  "| Threshold | Precision | Recall |",
  "| ---: | ---: | ---: |",
  ...curve.map(
    (point) =>
      `| ${point.threshold} | ${percent(point.precision)} | ${percent(point.recall)} |`,
  ),
  "",
  `Thresholds: high ${thresholds.high}, medium ${thresholds.medium}, low ${thresholds.low}.`,
];
if (missedApps.length > 0) {
  lines.push("", `No rule matched: ${missedApps.join(", ")}.`);
}

if (audit) {
  lines.push("", "Feature families (leave-one-repository-out):");
  for (const families of [
    ["evidence"],
    ["evidence", "app"],
    ["evidence", "app", "kindByPlatform"],
    ["evidence", "app", "rules"],
    ["evidence", "app", "kindByPlatform", "rules"],
  ]) {
    lines.push(
      `- ${families.join(" + ")}: ${describe(evaluate(collected, families, platformAppCount))}`,
    );
  }
  lines.push("", "Weights with 90% bootstrap intervals (200 rounds):");
  const intervals = bootstrapWeights(samples, 200);
  for (const [name, weight] of Object.entries(model.weights).sort(
    (a, b) => Math.abs(b[1]) - Math.abs(a[1]),
  )) {
    const ci = intervals.get(name);
    const spans = ci && ci.low < 0 && ci.high > 0 ? " (spans 0)" : "";
    lines.push(
      `- ${name}: ${weight} [${ci?.low.toFixed(2)}, ${ci?.high.toFixed(2)}]${spans}`,
    );
  }
  lines.push(
    "",
    `Rule ablations against the baseline (${describe(evaluation)}):`,
  );
  const seen = new Set(collected.samples.map((s) => s.platform));
  for (const ablation of ablations(FRAMEWORKS, seen)) {
    log.info(`Ablating ${ablation.name}`);
    const affected = corpus.filter(
      (r) =>
        ablation.widens ||
        baseline.get(r.repo)?.platforms.has(ablation.platform),
    );
    // oxlint-disable-next-line no-await-in-loop -- one ablation at a time keeps the corpus clones' memory bounded and the log in order
    const rerun = await detectRepos(affected, ablation.frameworks, true);
    const result = evaluate(
      toSamples(new Map([...baseline, ...rerun])),
      MODEL_FAMILIES,
      platformAppCount,
    );
    const dTop = result.topOne - evaluation.topOne;
    const dLoss = result.logLoss - evaluation.logLoss;
    lines.push(
      `- ${ablation.name}: top-1 ${dTop >= 0 ? "+" : ""}${(dTop * 100).toFixed(1)} pts, log loss ${dLoss >= 0 ? "+" : ""}${dLoss.toFixed(4)}`,
    );
  }
}

// oxlint-disable-next-line no-console -- the report is the script's output
console.log(lines.join("\n"));

if (!(dryRun || audit)) {
  await writeFile(MODEL_PATH, `${JSON.stringify(model, null, 2)}\n`);
  log.info(`Wrote ${MODEL_PATH}`);
}
