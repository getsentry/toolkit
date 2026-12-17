import { describe, expect, test } from "vitest";
import {
  type PlatformModel,
  selectPlatforms,
} from "../../../src/lib/platform-detect/scorer.js";

const MODEL: PlatformModel = {
  version: 1,
  bias: 0,
  weights: {},
  thresholds: { high: 0.8, medium: 0.5, low: 0.1 },
  platformThresholds: { "node-cloudflare-workers": 0.3 },
  runtimes: ["node-cloudflare-workers", "electron"],
};

describe("selectPlatforms", () => {
  test("a runtime platform joins the framework it runs", () => {
    expect(
      selectPlatforms(
        [
          { platform: "node-cloudflare-workers", confidence: 0.4 },
          { platform: "javascript-sveltekit", confidence: 0.9 },
          { platform: "node", confidence: 0.2 },
        ],
        MODEL,
      ),
    ).toEqual(["javascript-sveltekit", "node-cloudflare-workers"]);
  });

  test("keeps one framework per family, the most confident", () => {
    expect(
      selectPlatforms(
        [
          { platform: "node-nestjs", confidence: 0.8 },
          { platform: "node-express", confidence: 0.6 },
          { platform: "javascript-react", confidence: 0.55 },
          { platform: "python-django", confidence: 0.7 },
        ],
        MODEL,
      ),
    ).toEqual(["node-nestjs", "python-django", "javascript-react"]);
  });

  test("a library gets no platforms", () => {
    expect(
      selectPlatforms(
        [{ platform: "javascript-react", confidence: 0.3 }],
        MODEL,
      ),
    ).toEqual([]);
  });
});
