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

import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { readFile, rename, writeFile } from "node:fs/promises";
import { mapBounded } from "../src/lib/fan-out.js";
import { logger } from "../src/lib/logger.js";
import {
  detectPlatforms,
  type FileSource,
  type FrameworkDef,
  FRAMEWORKS,
  RUNTIMES,
} from "../src/lib/platform-detect/detect.js";
import {
  type PlatformModel,
  scoreFeatures,
  selectPlatforms,
} from "../src/lib/platform-detect/scorer.js";
import { PLATFORM_SNAPSHOT } from "../src/lib/platform-snapshot.js";
import {
  bootstrapWeights,
  choosePlatformThresholds,
  chooseThresholds,
  crossValidate,
  fitLogistic,
  logLoss,
  type Prediction,
  precision,
  precisionRecallCurve,
  recall,
  type Sample,
  platformCounts,
  predictedSets,
  setAccuracy,
  topOneAccuracy,
} from "./lib/platform-calibration.js";
import {
  type CorpusApp,
  type CorpusRepo,
  readCorpus,
} from "./lib/platform-corpus.js";
import { CACHE_DIR, gitFileSource } from "./lib/platform-corpus-source.js";

const HUMAN_PATH = "script/platform-corpus.json";
const AUTO_PATH = "script/platform-corpus-auto.json";
/** Inputs of detection; the per-repository result cache is keyed on them */
const DETECTION_INPUTS = [
  "src/lib/platform-detect/rules.json",
  "src/lib/platform-detect/detect.ts",
  "src/lib/platform-detect/manifests.ts",
  "src/lib/platform-detect/workspace.ts",
];
/**
 * Sentry's own files, which an app only has because it already uses
 * Sentry. Calibration hides them, and drops any feature that names Sentry,
 * so the model can't learn the label from the SDK it was read from.
 */
const SENTRY_FILE_RE =
  /(?:^|\/)(?:sentry\.[\w.-]+|\.sentryclirc|sentry\.properties|sentry-cli\.[\w.]+)$/i;
const MODEL_PATH = "src/lib/platform-detect/model.json";
const FETCH_CONCURRENCY = 4;

const log = logger.withTag("calibrate");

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
  // Rule features can hold an `@` too, in scoped package names.
  kindByPlatform: (f) => !f.startsWith("sig:") && f.includes("@"),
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

/** With `--audit`, repositories read once and kept in memory, so ablations can rerun detection. */
const sources = new Map<string, FileSource>();

function corpusSource(repo: string, sha: string): FileSource {
  const key = `${repo}@${sha}`;
  const existing = sources.get(key);
  if (existing) {
    return existing;
  }
  const git = gitFileSource(repo, sha);
  const inner: FileSource = {
    files: git.files.filter((f) => !SENTRY_FILE_RE.test(f)),
    read: (paths) => git.read(paths),
  };
  if (!audit) {
    return inner;
  }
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
    readonly candidates: CachedApp["candidates"];
  }[];
};

/** Where detection results of each repository are cached for the current rules and code */
async function resultsDir(): Promise<string> {
  const hash = createHash("sha256");
  for (const content of await Promise.all(
    DETECTION_INPUTS.map((path) => readFile(path)),
  )) {
    hash.update(content);
  }
  const dir = join(CACHE_DIR, "results", hash.digest("hex").slice(0, 16));
  mkdirSync(dir, { recursive: true });
  return dir;
}

type CachedApp = {
  path: string;
  candidates: { platform: string; features: string[] }[];
};

async function detectRepos(
  repos: readonly CorpusRepo[],
  frameworks: readonly FrameworkDef[],
  options: { quiet: boolean; cacheDir?: string },
): Promise<Map<string, RepoResult>> {
  const results = await mapBounded(
    repos,
    async ({ repo, sha, apps }) => {
      const cacheFile =
        options.cacheDir &&
        join(options.cacheDir, `${repo.replace("/", "__")}@${sha}.json`);
      let detected: CachedApp[];
      if (cacheFile && existsSync(cacheFile)) {
        detected = JSON.parse(
          await readFile(cacheFile, "utf-8"),
        ) as CachedApp[];
      } else {
        if (!options.quiet) {
          log.info(`Detecting ${repo}`);
        }
        try {
          detected = (
            await detectPlatforms(corpusSource(repo, sha), {
              frameworks,
              model: NEUTRAL_MODEL,
              keepAll: true,
            })
          ).map((d) => ({
            path: d.path,
            candidates: d.candidates.map((c) => ({
              platform: c.platform,
              features: c.features.filter((f) => !/sentry/i.test(f)),
            })),
          }));
        } catch (error) {
          // A deleted or renamed repository has no commit to read.
          log.warn(`Skipping ${repo}`, error);
          return [repo, undefined] as const;
        }
        if (cacheFile) {
          // Write, then rename, so an interrupted run leaves no partial file.
          await writeFile(`${cacheFile}.tmp`, JSON.stringify(detected));
          await rename(`${cacheFile}.tmp`, cacheFile);
        }
      }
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
  return new Map(
    results.flatMap(([repo, result]) =>
      result ? [[repo, result] as const] : [],
    ),
  );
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

/** Labeled directories, keyed like predictions */
function labelsOf(
  repos: readonly CorpusRepo[],
): Map<string, readonly string[]> {
  return new Map(
    repos.flatMap((r) =>
      r.apps.map((a) => [`${r.repo}\u0000${a.path}`, a.platforms] as const),
    ),
  );
}

/** Top-1 accuracy and libraries rejected for predictions of some repositories */
function quality(
  predictions: readonly Prediction[],
  repos: readonly CorpusRepo[],
): Omit<Evaluation, "predictions" | "logLoss"> {
  const groups = new Set(repos.map((r) => r.repo));
  const own = predictions.filter((p) => groups.has(p.group));
  const labels = labelsOf(repos);
  const best = new Map<string, number>();
  for (const p of own) {
    const key = `${p.group}\u0000${p.app}`;
    best.set(key, Math.max(best.get(key) ?? 0, p.probability));
  }
  const libraries = [...labels].filter(
    ([, platforms]) => platforms.length === 0,
  );
  const rejected = libraries.filter(
    ([key]) => (best.get(key) ?? 0) < 0.5,
  ).length;
  return {
    topOne: topOneAccuracy(own, labels.size - libraries.length),
    librariesRejected: libraries.length === 0 ? 1 : rejected / libraries.length,
  };
}

function evaluate(
  collected: Collected,
  families: readonly string[],
): Evaluation {
  const predictions = crossValidate(withFamilies(collected.samples, families));
  return {
    predictions,
    logLoss: logLoss(predictions),
    ...quality(predictions, corpus),
  };
}

function describe(evaluation: Evaluation): string {
  return `top-1 ${percent(evaluation.topOne)}, log loss ${evaluation.logLoss.toFixed(3)}, libraries rejected ${percent(evaluation.librariesRejected)}`;
}

/** Most rows the review file lists */
const REVIEW_ROWS = 300;

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Platforms a generic SDK label covers: `node` → `node`, `node-express`, ... */
function familyOf(platform: string): string[] {
  return PLATFORM_SNAPSHOT.map((p) => p.platform).filter(
    (p) => p === platform || p.startsWith(`${platform}-`),
  );
}

/**
 * Write the auto labels most worth a person's check as CSV: pending rows,
 * whose SDK covers several platforms, with the model's pick among them;
 * rows with several platforms; and rows where the cross-validated model
 * disagrees most with the label.
 */
async function writeReview(path: string): Promise<void> {
  type Row = { score: number; cells: string[] };
  const rows: Row[] = [];
  const top = (list: readonly { platform: string; probability: number }[]) =>
    [...list]
      .sort((a, b) => b.probability - a.probability)
      .slice(0, 3)
      .map((c) => `${c.platform} ${c.probability.toFixed(2)}`)
      .join("; ");
  const url = (repo: string, sha: string, dir: string) =>
    `https://github.com/${repo}/tree/${sha}/${dir}`;
  const byApp = new Map<string, Prediction[]>();
  for (const p of predictions) {
    const key = `${p.group}\u0000${p.app}`;
    byApp.set(key, [...(byApp.get(key) ?? []), p]);
  }
  for (const r of corpus) {
    if (humanGroups.has(r.repo)) {
      continue;
    }
    for (const app of r.apps) {
      if (app.source === "human") {
        continue;
      }
      const list = byApp.get(`${r.repo}\u0000${app.path}`) ?? [];
      const best = [...list].sort((a, b) => b.probability - a.probability)[0];
      const why: string[] = [];
      let score = 0;
      if (app.platforms.length > 1) {
        why.push("several Sentry SDKs");
        score += 1;
      }
      if (best && !best.label && best.probability >= 0.6) {
        why.push(`model prefers ${best.platform}`);
        score += best.probability;
      }
      const lowest = Math.min(
        ...app.platforms.map(
          (p) => list.find((c) => c.platform === p)?.probability ?? 0,
        ),
      );
      if (app.platforms.length > 0 && lowest < 0.2) {
        why.push("model gives a labeled platform little weight");
        score += 1 - lowest;
      }
      if (app.platforms.length === 0 && best && best.probability >= 0.5) {
        why.push(`library, but the model calls it ${best.platform}`);
        score += best.probability;
      }
      if (why.length > 0) {
        rows.push({
          score,
          cells: [
            url(r.repo, r.sha, app.path),
            app.path || ".",
            app.platforms.join(" + ") || "(library)",
            top(list),
            why.join("; "),
          ],
        });
      }
    }
  }
  const pendingResults = await detectRepos(pending, FRAMEWORKS, {
    quiet: false,
    cacheDir,
  });
  const pendingRows: Row[] = [];
  for (const r of pending) {
    for (const { app, candidates } of pendingResults.get(r.repo)?.apps ?? []) {
      const scored = candidates.map((c) => ({
        platform: c.platform,
        probability: scoreFeatures(c.features, model),
      }));
      const family = new Set(app.platforms.flatMap(familyOf));
      const pick = scored
        .filter((c) => family.has(c.platform))
        .sort((a, b) => b.probability - a.probability)[0];
      const sdks = app.sdks ?? [];
      pendingRows.push({
        score: 0,
        cells: [
          url(r.repo, r.sha, app.path),
          app.path || ".",
          pick?.platform ?? app.platforms.join(" + "),
          top(scored),
          family.size > 1
            ? `generic SDK (${sdks.join(", ")}) covers ${family.size} platforms`
            : `${sdks.join(", ")} in a project that may be a library, not the app`,
        ],
      });
    }
  }
  rows.sort((a, b) => b.score - a.score);
  const disputed = rows.slice(0, Math.floor(REVIEW_ROWS / 2));
  // Spread the pending rows over SDK families.
  const families = new Map<string, Row[]>();
  for (const row of pendingRows) {
    const family = row.cells[4] ?? "";
    families.set(family, [...(families.get(family) ?? []), row]);
  }
  const spread: Row[] = [];
  for (let i = 0; spread.length < REVIEW_ROWS - disputed.length; i += 1) {
    const before = spread.length;
    for (const list of families.values()) {
      const row = list[i];
      if (row && spread.length < REVIEW_ROWS - disputed.length) {
        spread.push(row);
      }
    }
    if (spread.length === before) {
      break;
    }
  }
  const header = [
    "repo_url",
    "directory",
    "proposed_labels",
    "model_top",
    "why_doubtful",
  ];
  const csv = [header, ...[...disputed, ...spread].map((r) => r.cells)]
    .map((cells) => cells.map(csvCell).join(","))
    .join("\n");
  await writeFile(path, `${csv}\n`);
  log.info(
    `Wrote ${disputed.length + spread.length} rows to review to ${path}`,
  );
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
const reviewArg = process.argv.indexOf("--review");
const reviewPath = reviewArg === -1 ? undefined : process.argv[reviewArg + 1];

const human = await readCorpus(HUMAN_PATH);
const autoRows = existsSync(AUTO_PATH) ? await readCorpus(AUTO_PATH) : [];
function onlyApps(
  repos: readonly CorpusRepo[],
  keep: (app: CorpusApp) => boolean,
): CorpusRepo[] {
  return repos
    .map((r) => ({ ...r, apps: r.apps.filter(keep) }))
    .filter((r) => r.apps.length > 0);
}
const auto = onlyApps(autoRows, (a) => a.source !== "pending");
const pending = onlyApps(autoRows, (a) => a.source === "pending");
validateCorpus([...human, ...auto]);
mkdirSync(CACHE_DIR, { recursive: true });
const cacheDir = await resultsDir();

const baseline = await detectRepos([...human, ...auto], FRAMEWORKS, {
  quiet: false,
  cacheDir,
});
/** Repositories that could be read at their pinned commit */
const corpus = [...human, ...auto].filter((r) => baseline.has(r.repo));
const humanRead = human.filter((r) => baseline.has(r.repo));
const collected = toSamples(baseline);
const { missed, missedApps } = collected;
const totalMissed = [...missed.values()].reduce((a, b) => a + b, 0);
const labels = labelsOf(corpus);
const appCount = labels.size;
const libraryCount = [...labels.values()].filter((l) => l.length === 0).length;
const multiLabels = new Map([...labels].filter(([, l]) => l.length > 1));

const samples = withFamilies(collected.samples, MODEL_FAMILIES);
const evaluation = evaluate(collected, MODEL_FAMILIES);
const { predictions } = evaluation;
const thresholds = chooseThresholds(predictions, totalMissed);
const platformThresholds = choosePlatformThresholds(predictions, missed);
const thresholdOf = (platform: string) =>
  platformThresholds[platform] ?? thresholds.medium;
const model: PlatformModel = {
  version: 1,
  ...fitLogistic(samples),
  thresholds,
  platformThresholds,
  runtimes: RUNTIMES,
};
const predicted = predictedSets(predictions, (candidates) =>
  selectPlatforms(candidates, model),
);

const humanGroups = new Set(humanRead.map((r) => r.repo));
const humanQuality = quality(predictions, humanRead);
const curve = precisionRecallCurve(
  predictions,
  [0.2, 0.3, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.8, 0.9],
  totalMissed,
);
const lines = [
  `Corpus: ${corpus.length} repositories (${humanRead.length} labeled by hand, ${corpus.length - humanRead.length} from their Sentry SDKs), ` +
    `${appCount} labeled directories: ${appCount - libraryCount} apps (${multiLabels.size} with several platforms) and ${libraryCount} libraries; ` +
    `${samples.length} candidates. ${pending.reduce((n, r) => n + r.apps.length, 0)} directories wait for a person to label them and are left out.`,
  "",
  "Cross-validated, 10 folds of whole repositories:",
  "",
  "| Rows | Top-1 | Exact platform set | Libraries rejected |",
  "| --- | ---: | ---: | ---: |",
  `| All | ${percent(evaluation.topOne)} | ${percent(setAccuracy(predicted, labels))} | ${percent(evaluation.librariesRejected)} |`,
  `| Labeled by hand | ${percent(humanQuality.topOne)} | ${percent(setAccuracy(predicted, labelsOf(humanRead)))} | ${percent(humanQuality.librariesRejected)} |`,
  `| Apps with several platforms | — | ${percent(setAccuracy(predicted, multiLabels))} | — |`,
  "",
  `Log loss ${evaluation.logLoss.toFixed(3)}. Platforms without their own threshold use ${thresholds.medium}.`,
  "",
  "| Platform | Labeled | Threshold | Precision | Recall |",
  "| --- | ---: | ---: | ---: | ---: |",
  ...[...platformCounts(predicted, labels)]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([platform, counts]) => {
      const labeled = counts.tp + counts.fn;
      const p = counts.tp + counts.fp === 0 ? "—" : percent(precision(counts));
      const r = labeled === 0 ? "—" : percent(recall(counts));
      const own = platformThresholds[platform] === undefined ? "" : "*";
      return `| ${platform} | ${labeled} | ${thresholdOf(platform)}${own} | ${p} | ${r} |`;
    }),
  "",
  "\\* the platform's own threshold.",
  "",
  "| Threshold | Precision | Recall |",
  "| ---: | ---: | ---: |",
  ...curve.map(
    (point) =>
      `| ${point.threshold} | ${percent(point.precision)} | ${percent(point.recall)} |`,
  ),
  "",
  `Levels: high ${thresholds.high}, medium ${thresholds.medium}, low ${thresholds.low}.`,
];
if (missedApps.length > 0) {
  lines.push(
    "",
    `No rule matched ${missedApps.length} labeled platforms: ${[...missed]
      .sort((a, b) => b[1] - a[1])
      .map(([platform, n]) => `${platform} ${n}`)
      .join(", ")}.`,
  );
}

if (reviewPath) {
  await writeReview(reviewPath);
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
      `- ${families.join(" + ")}: ${describe(evaluate(collected, families))}`,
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
    const rerun = await detectRepos(affected, ablation.frameworks, {
      quiet: true,
    });
    const result = evaluate(
      toSamples(new Map([...baseline, ...rerun])),
      MODEL_FAMILIES,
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
