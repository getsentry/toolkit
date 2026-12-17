/**
 * Platform detection scorer: turns the signals found for one platform
 * candidate into a confidence with a logistic model, and the confidence into
 * a level. The weights and thresholds come from
 * `script/calibrate-platform-detect.ts`, which fits them on a corpus of
 * public repositories, so nothing here is set by hand.
 *
 * Self-contained on purpose (no CLI imports): other tools that read the
 * published model can use the same scoring.
 */

/** Confidence level of a platform candidate. */
export type DetectionLevel = "high" | "medium" | "low";

/** A fitted logistic model for platform candidates. */
export type PlatformModel = {
  /** Format version of this file */
  readonly version: 1;
  /** Intercept */
  readonly bias: number;
  /**
   * Weight of each feature. A feature is a signal kind (`dependency`,
   * `configFile`, ...), a modifier (`superseded`, `fallback`), or
   * `platform:<id>`, a per-platform offset. Features the model doesn't list
   * weigh 0.
   */
  readonly weights: Readonly<Record<string, number>>;
  /** Lowest confidence of each level; below `low`, a candidate is dropped */
  readonly thresholds: Readonly<Record<DetectionLevel, number>>;
  /**
   * Lowest confidence at which a platform joins an app's platforms. An app
   * can need several (SvelteKit on Cloudflare Workers), so each platform has
   * its own threshold; platforms not listed use `thresholds.medium`.
   */
  readonly platformThresholds?: Readonly<Record<string, number>>;
  /**
   * Platforms that set up the runtime an app's framework runs on, such as
   * Cloudflare Workers or Electron. One of these can join a framework
   * platform in an app's set; see `selectPlatforms`.
   */
  readonly runtimes?: readonly string[];
};

/** Probability that a candidate with these features is the right platform. */
export function scoreFeatures(
  features: Iterable<string>,
  model: PlatformModel,
): number {
  let z = model.bias;
  for (const feature of features) {
    z += model.weights[feature] ?? 0;
  }
  return 1 / (1 + Math.exp(-z));
}

/**
 * The platforms of one app: candidates at or above their platform's
 * threshold, most confident first, at most one per family. A family is a
 * runtime platform on its own, or the prefix of a platform ID (`javascript`,
 * `node`, `python`, ...), so SvelteKit can join Cloudflare Workers and a
 * Django app can join its React frontend, but a Flask app that also depends
 * on FastAPI gets only the more likely of the two.
 */
export function selectPlatforms(
  candidates: readonly { platform: string; confidence: number }[],
  model: PlatformModel,
): string[] {
  const runtimes = new Set(model.runtimes);
  const families = new Set<string>();
  const selected: string[] = [];
  for (const { platform, confidence } of [...candidates].sort(
    (a, b) => b.confidence - a.confidence,
  )) {
    const family = runtimes.has(platform)
      ? platform
      : (platform.split("-")[0] ?? platform);
    const threshold =
      model.platformThresholds?.[platform] ?? model.thresholds.medium;
    if (confidence >= threshold && !families.has(family)) {
      families.add(family);
      selected.push(platform);
    }
  }
  return selected;
}

/** The level of a confidence, or `undefined` below the `low` threshold. */
export function levelOf(
  confidence: number,
  model: PlatformModel,
): DetectionLevel | undefined {
  const { high, medium, low } = model.thresholds;
  if (confidence >= high) {
    return "high";
  }
  if (confidence >= medium) {
    return "medium";
  }
  return confidence >= low ? "low" : undefined;
}
