/**
 * Tests for the scorer calibration in script/lib/platform-calibration.ts.
 */

import { describe, expect, test } from "vitest";
import {
  bootstrapWeights,
  choosePlatformThresholds,
  chooseThresholds,
  countAt,
  crossValidate,
  fitLogistic,
  logLoss,
  type Prediction,
  precisionRecallCurve,
  type Sample,
  platformCounts,
  predictedSets,
  setAccuracy,
  topOneAccuracy,
} from "../../script/lib/platform-calibration.js";

function sample(
  group: string,
  features: string[],
  label: boolean,
  platform = "node",
): Sample {
  return { group, app: "", platform, features, label };
}

const SAMPLES: Sample[] = ["a", "b", "c", "d"].flatMap((group) => [
  sample(group, ["dependency", "configFile"], true),
  sample(group, ["dependency", "superseded"], false),
  sample(group, ["fallback"], false),
]);

describe("fitLogistic", () => {
  test("weighs features by how often they mark the right platform", () => {
    const { weights } = fitLogistic(SAMPLES);
    expect(weights["configFile"]).toBeGreaterThan(0);
    expect(weights["superseded"]).toBeLessThan(0);
    expect(weights["fallback"]).toBeLessThan(0);
  });

  test("is deterministic", () => {
    expect(fitLogistic(SAMPLES)).toEqual(fitLogistic([...SAMPLES]));
  });
});

describe("crossValidate", () => {
  test("holds out whole groups, in folds once there are more groups than folds", () => {
    const many = Array.from({ length: 30 }, (_, i) => `repo-${i}`).flatMap(
      (group) => [
        sample(group, ["dependency"], true),
        sample(group, ["fallback"], false),
      ],
    );
    const predictions = crossValidate(many, 5);
    expect(predictions).toHaveLength(many.length);
    expect(new Set(predictions.map((p) => p.group)).size).toBe(30);
    expect(crossValidate(many, 5)).toEqual(predictions);
  });

  test("predicts every sample once, from a model fitted without its group", () => {
    const predictions = crossValidate(SAMPLES);
    expect(predictions).toHaveLength(SAMPLES.length);
    const right = predictions.filter((p) => p.label);
    const wrong = predictions.filter((p) => !p.label);
    expect(Math.min(...right.map((p) => p.probability))).toBeGreaterThan(
      Math.max(...wrong.map((p) => p.probability)),
    );
  });
});

function prediction(
  probability: number,
  label: boolean,
  platform = "node",
  app = "",
): Prediction {
  return { group: "g", app, platform, features: [], label, probability };
}

describe("thresholds and counts", () => {
  const predictions = [
    prediction(0.9, true),
    prediction(0.8, true),
    prediction(0.6, false),
    prediction(0.4, true),
    prediction(0.2, false),
  ];

  test("low ≤ medium ≤ high", () => {
    const { low, medium, high } = chooseThresholds(predictions, 0);
    expect(low).toBeLessThanOrEqual(medium);
    expect(medium).toBeLessThanOrEqual(high);
  });

  test("labels no rule produced count as misses", () => {
    expect(countAt(predictions, 0.5, 2)).toEqual({ tp: 2, fp: 1, fn: 3 });
  });

  test("top-one accuracy takes each app's most likely candidate", () => {
    expect(
      topOneAccuracy(
        [
          prediction(0.9, true, "javascript-nextjs", "web"),
          prediction(0.5, false, "javascript-react", "web"),
          prediction(0.7, false, "node", "api"),
          prediction(0.3, true, "node-express", "api"),
        ],
        2,
      ),
    ).toBe(0.5);
  });
});

describe("threshold-free measures", () => {
  test("log loss is lower for confident right answers", () => {
    const good = [prediction(0.9, true), prediction(0.1, false)];
    const bad = [prediction(0.4, true), prediction(0.6, false)];
    expect(logLoss(good)).toBeLessThan(logLoss(bad));
  });

  test("the precision-recall curve trades recall for precision", () => {
    const curve = precisionRecallCurve(
      [prediction(0.9, true), prediction(0.6, false), prediction(0.4, true)],
      [0.3, 0.7],
    );
    expect(curve).toEqual([
      { threshold: 0.3, precision: 2 / 3, recall: 1 },
      { threshold: 0.7, precision: 1, recall: 0.5 },
    ]);
  });

  test("bootstrap intervals are deterministic and bracket the fitted weight", () => {
    const intervals = bootstrapWeights(SAMPLES, 20);
    expect(bootstrapWeights(SAMPLES, 20)).toEqual(intervals);
    const superseded = intervals.get("superseded");
    expect(superseded?.high).toBeLessThan(0);
  });
});

describe("multi-label output", () => {
  const twoPlatforms = (group: string): Prediction[] => [
    {
      group,
      app: "",
      platform: "javascript-sveltekit",
      features: [],
      label: true,
      probability: 0.9,
    },
    {
      group,
      app: "",
      platform: "node-cloudflare-workers",
      features: [],
      label: true,
      probability: 0.4,
    },
    {
      group,
      app: "",
      platform: "node",
      features: [],
      label: false,
      probability: 0.2,
    },
  ];

  test("set accuracy needs the predicted set to equal the labeled set", () => {
    const predictions = [...twoPlatforms("a"), ...twoPlatforms("b")];
    const labels = new Map([
      ["a\u0000", ["javascript-sveltekit", "node-cloudflare-workers"]],
      ["b\u0000", ["javascript-sveltekit"]],
    ]);
    const above = (threshold: (p: string) => number) =>
      predictedSets(predictions, (candidates) =>
        candidates
          .filter((c) => c.confidence >= threshold(c.platform))
          .map((c) => c.platform),
      );
    expect(
      setAccuracy(
        above(() => 0.5),
        labels,
      ),
    ).toBe(0.5);
    expect(
      setAccuracy(
        above((p) => (p === "node-cloudflare-workers" ? 0.3 : 0.5)),
        labels,
      ),
    ).toBe(0.5);
    expect(
      setAccuracy(
        above(() => 0.5),
        new Map([["c\u0000", []]]),
      ),
    ).toBe(1);
    expect(
      platformCounts(
        above(() => 0.5),
        labels,
      ).get("node-cloudflare-workers"),
    ).toEqual({ tp: 0, fp: 0, fn: 1 });
  });

  test("a platform with enough labeled apps gets its own threshold", () => {
    const predictions = Array.from({ length: 20 }, (_, i) =>
      twoPlatforms(`g${i}`),
    ).flat();
    const thresholds = choosePlatformThresholds(predictions, new Map());
    expect(thresholds["node-cloudflare-workers"]).toBeLessThanOrEqual(0.4);
    expect(thresholds["javascript-sveltekit"]).toBeLessThanOrEqual(0.9);
    // Too few labeled apps: node uses the global threshold.
    expect(thresholds["node"]).toBeUndefined();
  });
});
