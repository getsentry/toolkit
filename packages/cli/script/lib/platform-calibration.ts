/**
 * Fitting and evaluation for platform detection's scorer: L2-regularized
 * logistic regression over binary features, leave-one-repository-out
 * predictions, threshold selection, and per-platform precision and recall.
 * Pure and deterministic, so the same corpus always gives the same model.
 */

import type {
  DetectionLevel,
  PlatformModel,
} from "../../src/lib/platform-detect/scorer.js";
import { scoreFeatures } from "../../src/lib/platform-detect/scorer.js";

/** One candidate from a labeled app. */
export type Sample = {
  /** Corpus repository the app belongs to (the cross-validation group) */
  readonly group: string;
  /** Labeled app directory, for the report */
  readonly app: string;
  readonly platform: string;
  readonly features: readonly string[];
  /** Whether the platform is one of the app's labels */
  readonly label: boolean;
};

/** A sample with a predicted probability. */
export type Prediction = Sample & { readonly probability: number };

/** Newton steps; the fit converges in far fewer */
const MAX_STEPS = 50;
/** L2 penalty; keeps per-platform offsets near 0 for platforms with few samples */
const L2 = 0.02;

/** Solve `a x = b` for a symmetric positive definite `a` (Cholesky); `a` is overwritten. */
function solveSpd(a: Float64Array[], b: Float64Array): Float64Array {
  const n = b.length;
  for (let j = 0; j < n; j += 1) {
    const rowJ = a[j] as Float64Array;
    let diag = rowJ[j] ?? 0;
    for (let k = 0; k < j; k += 1) {
      diag -= (rowJ[k] ?? 0) ** 2;
    }
    const pivot = Math.sqrt(Math.max(diag, 1e-12));
    rowJ[j] = pivot;
    for (let i = j + 1; i < n; i += 1) {
      const rowI = a[i] as Float64Array;
      let sum = rowI[j] ?? 0;
      for (let k = 0; k < j; k += 1) {
        sum -= (rowI[k] ?? 0) * (rowJ[k] ?? 0);
      }
      rowI[j] = sum / pivot;
    }
  }
  const x = Float64Array.from(b);
  for (let i = 0; i < n; i += 1) {
    const row = a[i] as Float64Array;
    let sum = x[i] ?? 0;
    for (let k = 0; k < i; k += 1) {
      sum -= (row[k] ?? 0) * (x[k] ?? 0);
    }
    x[i] = sum / (row[i] ?? 1);
  }
  for (let i = n - 1; i >= 0; i -= 1) {
    let sum = x[i] ?? 0;
    for (let k = i + 1; k < n; k += 1) {
      sum -= ((a[k] as Float64Array)[i] ?? 0) * (x[k] ?? 0);
    }
    x[i] = sum / ((a[i] as Float64Array)[i] ?? 1);
  }
  return x;
}

/**
 * Fit bias and feature weights: minimize the mean log loss plus
 * `L2 / 2 · |w|²` (the bias isn't penalized) with Newton's method. Features
 * are binary, the objective is convex, and features are visited in sorted
 * order, so the same samples always give the same model.
 */
export function fitLogistic(samples: readonly Sample[]): {
  bias: number;
  weights: Record<string, number>;
} {
  const names = [...new Set(samples.flatMap((s) => s.features))].sort();
  const indexOf = new Map(names.map((name, i) => [name, i + 1]));
  // Column 0 is the bias.
  const rows = samples.map((s) => ({
    x: [0, ...new Set(s.features.flatMap((f) => indexOf.get(f) ?? []))],
    y: s.label ? 1 : 0,
  }));
  const size = names.length + 1;
  const w = new Float64Array(size);
  const n = Math.max(rows.length, 1);
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const grad = new Float64Array(size);
    const hessian = Array.from({ length: size }, () => new Float64Array(size));
    for (const { x, y } of rows) {
      let z = 0;
      for (const i of x) {
        z += w[i] ?? 0;
      }
      const p = 1 / (1 + Math.exp(-z));
      const curvature = p * (1 - p);
      for (const i of x) {
        grad[i] = (grad[i] ?? 0) + (p - y) / n;
        const row = hessian[i] as Float64Array;
        for (const j of x) {
          row[j] = (row[j] ?? 0) + curvature / n;
        }
      }
    }
    for (let i = 1; i < size; i += 1) {
      grad[i] = (grad[i] ?? 0) + L2 * (w[i] ?? 0);
      const row = hessian[i] as Float64Array;
      row[i] = (row[i] ?? 0) + L2;
    }
    (hessian[0] as Float64Array)[0] =
      ((hessian[0] as Float64Array)[0] ?? 0) + 1e-9;
    const delta = solveSpd(hessian, grad);
    let largest = 0;
    for (let i = 0; i < size; i += 1) {
      w[i] = (w[i] ?? 0) - (delta[i] ?? 0);
      largest = Math.max(largest, Math.abs(delta[i] ?? 0));
    }
    if (largest < 1e-9) {
      break;
    }
  }
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return {
    bias: round(w[0] ?? 0),
    weights: Object.fromEntries(
      names.map((name, i) => [name, round(w[i + 1] ?? 0)]),
    ),
  };
}

/**
 * Predict each sample with a model fitted on every other group, so a
 * repository never scores with weights it helped fit.
 */
/** A stable hash of a string (FNV-1a), for fold assignment */
function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * Predict each sample with a model fitted without its group (repository):
 * leave-one-group-out with up to `folds` groups, otherwise `folds` folds of
 * whole groups, assigned by hash so a corpus change moves few groups.
 */
export function crossValidate(
  samples: readonly Sample[],
  folds = 10,
): Prediction[] {
  const groups = [...new Set(samples.map((s) => s.group))].sort();
  const foldOf = new Map(
    groups.map((g, i) => [
      g,
      groups.length <= folds ? i : hashString(g) % folds,
    ]),
  );
  const foldIds = [...new Set(foldOf.values())].sort((a, b) => a - b);
  return foldIds.flatMap((fold) => {
    const fitted = fitLogistic(
      samples.filter((s) => foldOf.get(s.group) !== fold),
    );
    const model: PlatformModel = {
      version: 1,
      ...fitted,
      thresholds: { high: 1, medium: 1, low: 0 },
    };
    return samples
      .filter((s) => foldOf.get(s.group) === fold)
      .map((s) => ({ ...s, probability: scoreFeatures(s.features, model) }));
  });
}

export type Counts = { tp: number; fp: number; fn: number };

/** Counts at `threshold`; `missed` adds labels that no rule produced. */
export function countAt(
  predictions: readonly Prediction[],
  threshold: number,
  missed = 0,
): Counts {
  const counts = { tp: 0, fp: 0, fn: missed };
  for (const p of predictions) {
    const predicted = p.probability >= threshold;
    if (predicted && p.label) {
      counts.tp += 1;
    } else if (predicted) {
      counts.fp += 1;
    } else if (p.label) {
      counts.fn += 1;
    }
  }
  return counts;
}

/** Precision (1 when nothing is predicted). */
export function precision({ tp, fp }: Counts): number {
  return tp + fp === 0 ? 1 : tp / (tp + fp);
}

/** Recall (1 when nothing is labeled). */
export function recall({ tp, fn }: Counts): number {
  return tp + fn === 0 ? 1 : tp / (tp + fn);
}

function f1(counts: Counts): number {
  const p = precision(counts);
  const r = recall(counts);
  return p + r === 0 ? 0 : (2 * p * r) / (p + r);
}

/**
 * Thresholds from cross-validated predictions: `medium` maximizes F1,
 * `high` is the lowest threshold at or above it with precision ≥ 0.95, and
 * `low` the lowest at or below it with precision ≥ 0.5.
 */
export function chooseThresholds(
  predictions: readonly Prediction[],
  missed: number,
): Record<DetectionLevel, number> {
  const candidates = [...new Set(predictions.map((p) => p.probability))].sort(
    (a, b) => a - b,
  );
  let medium = 0.5;
  let best = -1;
  for (const t of candidates) {
    const score = f1(countAt(predictions, t, missed));
    if (score > best) {
      best = score;
      medium = t;
    }
  }
  const high =
    candidates.find(
      (t) => t >= medium && precision(countAt(predictions, t, missed)) >= 0.95,
    ) ?? Math.max(medium, ...candidates);
  const low =
    candidates.find(
      (t) => t <= medium && precision(countAt(predictions, t, missed)) >= 0.5,
    ) ?? medium;
  const round = (v: number) => Math.floor(v * 1000) / 1000;
  return { high: round(high), medium: round(medium), low: round(low) };
}

/**
 * Share of apps whose most likely candidate is one of their labels.
 * `appCount` counts apps with at least one label; an app no rule matched
 * counts as wrong.
 */
export function topOneAccuracy(
  predictions: readonly Prediction[],
  appCount: number,
): number {
  const best = new Map<string, Prediction>();
  for (const p of predictions) {
    const key = `${p.group}\u0000${p.app}`;
    const current = best.get(key);
    if (!current || p.probability > current.probability) {
      best.set(key, p);
    }
  }
  const correct = [...best.values()].filter((p) => p.label).length;
  return appCount === 0 ? 1 : correct / appCount;
}

/** Mean log loss of the predictions; lower is better, and it needs no threshold. */
export function logLoss(predictions: readonly Prediction[]): number {
  if (predictions.length === 0) {
    return 0;
  }
  const eps = 1e-9;
  let total = 0;
  for (const p of predictions) {
    const q = Math.min(Math.max(p.probability, eps), 1 - eps);
    total -= p.label ? Math.log(q) : Math.log(1 - q);
  }
  return total / predictions.length;
}

/** Precision and recall at each threshold, for the report's curve. */
export function precisionRecallCurve(
  predictions: readonly Prediction[],
  thresholds: readonly number[],
  missed = 0,
): { threshold: number; precision: number; recall: number }[] {
  return thresholds.map((threshold) => {
    const counts = countAt(predictions, threshold, missed);
    return {
      threshold,
      precision: precision(counts),
      recall: recall(counts),
    };
  });
}

/** Deterministic pseudo-random numbers in [0, 1) (mulberry32). */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Bootstrap interval of each fitted weight: refit on repositories drawn with
 * replacement, and take the 5th and 95th percentiles. A weight whose
 * interval spans 0 isn't backed by the corpus.
 */
export function bootstrapWeights(
  samples: readonly Sample[],
  rounds: number,
  seed = 1,
): Map<string, { low: number; high: number }> {
  const groups = [...new Set(samples.map((s) => s.group))].sort();
  const byGroup = new Map(
    groups.map((g) => [g, samples.filter((s) => s.group === g)]),
  );
  const random = seededRandom(seed);
  const draws = new Map<string, number[]>();
  for (let round = 0; round < rounds; round += 1) {
    const drawn = groups.flatMap(
      () =>
        byGroup.get(groups[Math.floor(random() * groups.length)] ?? "") ?? [],
    );
    const { weights } = fitLogistic(drawn);
    for (const name of new Set(samples.flatMap((s) => s.features))) {
      const list = draws.get(name) ?? [];
      list.push(weights[name] ?? 0);
      draws.set(name, list);
    }
  }
  const percentile = (sorted: number[], q: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  return new Map(
    [...draws].map(([name, values]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return [
        name,
        { low: percentile(sorted, 0.05), high: percentile(sorted, 0.95) },
      ];
    }),
  );
}

/** Fewest labeled apps a platform needs for its own threshold */
const MIN_PLATFORM_POSITIVES = 15;

/**
 * Per-platform thresholds: for each platform with enough labeled apps, the
 * confidence with the best F1 on that platform's candidates. Others use the
 * global threshold, so they're left out.
 */
export function choosePlatformThresholds(
  predictions: readonly Prediction[],
  missedByPlatform: ReadonlyMap<string, number>,
): Record<string, number> {
  const byPlatform = new Map<string, Prediction[]>();
  for (const p of predictions) {
    byPlatform.set(p.platform, [...(byPlatform.get(p.platform) ?? []), p]);
  }
  const result: Record<string, number> = {};
  for (const [platform, list] of [...byPlatform].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const missed = missedByPlatform.get(platform) ?? 0;
    if (list.filter((p) => p.label).length + missed < MIN_PLATFORM_POSITIVES) {
      continue;
    }
    let best = -1;
    let threshold = 0.5;
    for (const t of [...new Set(list.map((p) => p.probability))].sort(
      (a, b) => a - b,
    )) {
      const score = f1(countAt(list, t, missed));
      if (score > best) {
        best = score;
        threshold = t;
      }
    }
    result[platform] = Math.floor(threshold * 1000) / 1000;
  }
  return result;
}

/** Picks an app's platforms from its scored candidates. */
export type PlatformSelector = (
  candidates: readonly { platform: string; confidence: number }[],
) => readonly string[];

/** The platform set predicted for each app, keyed like the labels */
export function predictedSets(
  predictions: readonly Prediction[],
  select: PlatformSelector,
): Map<string, Set<string>> {
  const byApp = new Map<string, { platform: string; confidence: number }[]>();
  for (const p of predictions) {
    const key = `${p.group}\u0000${p.app}`;
    const list = byApp.get(key) ?? [];
    list.push({ platform: p.platform, confidence: p.probability });
    byApp.set(key, list);
  }
  return new Map([...byApp].map(([key, list]) => [key, new Set(select(list))]));
}

/**
 * Share of labeled directories whose predicted platform set equals the
 * labeled set exactly. A library's labeled set is empty.
 */
export function setAccuracy(
  predicted: ReadonlyMap<string, ReadonlySet<string>>,
  labels: ReadonlyMap<string, readonly string[]>,
): number {
  let exact = 0;
  for (const [key, labeled] of labels) {
    const set = predicted.get(key) ?? new Set<string>();
    if (set.size === labeled.length && labeled.every((p) => set.has(p))) {
      exact += 1;
    }
  }
  return labels.size === 0 ? 1 : exact / labels.size;
}

/**
 * Precision and recall counts of each platform over predicted sets. A
 * labeled platform with no candidate counts as missed.
 */
export function platformCounts(
  predicted: ReadonlyMap<string, ReadonlySet<string>>,
  labels: ReadonlyMap<string, readonly string[]>,
): Map<string, Counts> {
  const counts = new Map<string, Counts>();
  const add = (platform: string, field: keyof Counts) => {
    const c = counts.get(platform) ?? { tp: 0, fp: 0, fn: 0 };
    counts.set(platform, { ...c, [field]: c[field] + 1 });
  };
  for (const [key, labeled] of labels) {
    const set = predicted.get(key) ?? new Set<string>();
    for (const platform of labeled) {
      add(platform, set.has(platform) ? "tp" : "fn");
    }
    for (const platform of set) {
      if (!labeled.includes(platform)) {
        add(platform, "fp");
      }
    }
  }
  return counts;
}
