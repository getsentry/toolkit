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

const ITERATIONS = 4000;
const LEARNING_RATE = 0.5;
/** L2 penalty; keeps per-platform offsets near 0 for platforms with few samples */
const L2 = 0.02;

/**
 * Fit bias and feature weights by full-batch gradient descent. Starts from
 * zero and visits features in sorted order, so the result is deterministic.
 */
export function fitLogistic(samples: readonly Sample[]): {
  bias: number;
  weights: Record<string, number>;
} {
  const names = [...new Set(samples.flatMap((s) => s.features))].sort();
  const indexOf = new Map(names.map((name, i) => [name, i]));
  const rows = samples.map((s) => ({
    x: s.features.map((f) => indexOf.get(f) ?? -1),
    y: s.label ? 1 : 0,
  }));
  const w = new Float64Array(names.length);
  let b = 0;
  const n = Math.max(rows.length, 1);
  for (let iter = 0; iter < ITERATIONS; iter += 1) {
    const grad = new Float64Array(names.length);
    let gradB = 0;
    for (const { x, y } of rows) {
      let z = b;
      for (const i of x) {
        z += w[i] ?? 0;
      }
      const error = 1 / (1 + Math.exp(-z)) - y;
      gradB += error;
      for (const i of x) {
        grad[i] = (grad[i] ?? 0) + error;
      }
    }
    b -= (LEARNING_RATE * gradB) / n;
    for (let i = 0; i < names.length; i += 1) {
      w[i] =
        (w[i] ?? 0) - LEARNING_RATE * ((grad[i] ?? 0) / n + L2 * (w[i] ?? 0));
    }
  }
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return {
    bias: round(b),
    weights: Object.fromEntries(
      names.map((name, i) => [name, round(w[i] ?? 0)]),
    ),
  };
}

/**
 * Predict each sample with a model fitted on every other group, so a
 * repository never scores with weights it helped fit.
 */
export function crossValidate(samples: readonly Sample[]): Prediction[] {
  const groups = [...new Set(samples.map((s) => s.group))].sort();
  return groups.flatMap((group) => {
    const fitted = fitLogistic(samples.filter((s) => s.group !== group));
    const model: PlatformModel = {
      version: 1,
      ...fitted,
      thresholds: { high: 1, medium: 1, low: 0 },
    };
    return samples
      .filter((s) => s.group === group)
      .map((s) => ({ ...s, probability: scoreFeatures(s.features, model) }));
  });
}

/** Precision and recall counts. */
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

/** Per-platform counts at `threshold`, with labels no rule produced as misses. */
export function countsByPlatform(
  predictions: readonly Prediction[],
  threshold: number,
  missedByPlatform: ReadonlyMap<string, number>,
): Map<string, Counts> {
  const platforms = new Set([
    ...predictions
      .filter((p) => p.label || p.probability >= threshold)
      .map((p) => p.platform),
    ...missedByPlatform.keys(),
  ]);
  return new Map(
    [...platforms].sort().map((platform) => [
      platform,
      countAt(
        predictions.filter((p) => p.platform === platform),
        threshold,
        missedByPlatform.get(platform) ?? 0,
      ),
    ]),
  );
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
