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
  FRAMEWORKS,
} from "../src/lib/platform-detect/detect.js";
import type { PlatformModel } from "../src/lib/platform-detect/scorer.js";
import { PLATFORM_SNAPSHOT } from "../src/lib/platform-snapshot.js";
import {
  chooseThresholds,
  countAt,
  countsByPlatform,
  crossValidate,
  fitLogistic,
  precision,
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

async function collectSamples(corpus: readonly CorpusRepo[]): Promise<{
  samples: Sample[];
  missed: Map<string, number>;
  missedApps: string[];
}> {
  const perRepo = await mapBounded(
    corpus,
    async ({ repo, sha, apps }) => {
      log.info(`Detecting ${repo}`);
      const detected = await detectPlatforms(gitFileSource(repo, sha), {
        model: NEUTRAL_MODEL,
        keepAll: true,
      });
      return apps.map((app) => ({
        repo,
        app,
        candidates: detected.find((d) => d.path === app.path)?.candidates ?? [],
      }));
    },
    FETCH_CONCURRENCY,
  );
  const samples: Sample[] = [];
  const missed = new Map<string, number>();
  const missedApps: string[] = [];
  for (const { repo, app, candidates } of perRepo.flat()) {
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
  return { samples, missed, missedApps };
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

const dryRun = process.argv.includes("--dry-run");
const corpus = (
  JSON.parse(await readFile(CORPUS_PATH, "utf-8")) as {
    repos: CorpusRepo[];
  }
).repos;
validateCorpus(corpus);
mkdirSync(CACHE_DIR, { recursive: true });

const { samples, missed, missedApps } = await collectSamples(corpus);
const totalMissed = [...missed.values()].reduce((a, b) => a + b, 0);
const appCount = corpus.reduce((n, r) => n + r.apps.length, 0);
const platformAppCount = corpus.reduce(
  (n, r) => n + r.apps.filter((a) => a.platforms.length > 0).length,
  0,
);

const predictions = crossValidate(samples);
const thresholds = chooseThresholds(predictions, totalMissed);
const model: PlatformModel = {
  version: 1,
  ...fitLogistic(samples),
  thresholds,
};

const overall = countAt(predictions, thresholds.medium, totalMissed);
const lines = [
  `Corpus: ${corpus.length} repositories, ${appCount} labeled directories ` +
    `(${appCount - platformAppCount} of them libraries with no platform), ${samples.length} candidates.`,
  `Leave-one-repository-out, at the medium threshold (${thresholds.medium}):`,
  `precision ${percent(precision(overall))}, recall ${percent(recall(overall))}, ` +
    `top candidate correct in ${percent(topOneAccuracy(predictions, platformAppCount))} of apps.`,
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
  `Thresholds: high ${thresholds.high}, medium ${thresholds.medium}, low ${thresholds.low}.`,
];
if (missedApps.length > 0) {
  lines.push("", `No rule matched: ${missedApps.join(", ")}.`);
}
// oxlint-disable-next-line no-console -- the report is the script's output
console.log(lines.join("\n"));

if (!dryRun) {
  await writeFile(MODEL_PATH, `${JSON.stringify(model, null, 2)}\n`);
  log.info(`Wrote ${MODEL_PATH}`);
}
