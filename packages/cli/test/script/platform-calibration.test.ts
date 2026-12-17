/**
 * Tests for the scorer calibration in script/lib/platform-calibration.ts.
 */

import { describe, expect, test } from "vitest";
import {
  bootstrapWeights,
  chooseThresholds,
  countAt,
  countsByPlatform,
  crossValidate,
  fitLogistic,
  logLoss,
  type Prediction,
  precisionRecallCurve,
  type Sample,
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
    const byPlatform = countsByPlatform(predictions, 0.5, new Map([["go", 1]]));
    expect(byPlatform.get("go")).toEqual({ tp: 0, fp: 0, fn: 1 });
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
