import { describe, expect, test } from "vitest";
import { SNAPSHOT_PLATFORM_IDS } from "../../src/lib/platform-snapshot.js";
import {
  COMMON_PLATFORMS,
  suggestPlatform as suggestFrom,
} from "../../src/lib/platforms.js";
import { WIZARD_INTEGRATIONS } from "../../src/lib/wizard/run.js";

const suggestPlatform = (invalid: string) =>
  suggestFrom(invalid, SNAPSHOT_PLATFORM_IDS);

describe("SNAPSHOT_PLATFORM_IDS", () => {
  test("has the registry's platforms and other", () => {
    expect(SNAPSHOT_PLATFORM_IDS).toContain("node-hono");
    expect(SNAPSHOT_PLATFORM_IDS).toContain("python-django");
    expect(SNAPSHOT_PLATFORM_IDS).toContain("other");
    expect(SNAPSHOT_PLATFORM_IDS).not.toContain("javascript-node");
  });
});

describe("suggestPlatform", () => {
  test("suggests suffix match: nextjs → javascript-nextjs", () => {
    const results = suggestPlatform("nextjs");
    expect(results).toContain("javascript-nextjs");
  });

  test("suggests suffix match: hono → node-hono", () => {
    const results = suggestPlatform("hono");
    expect(results).toContain("node-hono");
  });

  test("suggests prefix swap: javascript-node → node", () => {
    const results = suggestPlatform("javascript-node");
    expect(results).toContain("node");
  });

  test("suggests prefix swap: javascript-hono → node-hono", () => {
    const results = suggestPlatform("javascript-hono");
    expect(results).toContain("node-hono");
  });

  test("suggests fuzzy match for typo: noude → node family", () => {
    const results = suggestPlatform("noude");
    expect(results).toContain("node");
    expect(results.length).toBeGreaterThan(1);
    expect(results.some((r) => r.startsWith("node-"))).toBe(true);
  });

  test("suggests fuzzy match for typo: pythn → python family", () => {
    const results = suggestPlatform("pythn");
    expect(results).toContain("python");
    expect(results.length).toBeGreaterThan(1);
    expect(results.some((r) => r.startsWith("python-"))).toBe(true);
  });

  test("suggests fuzzy match for extra char: node-expresss → node-express", () => {
    const results = suggestPlatform("node-expresss");
    expect(results).toContain("node-express");
  });

  test("suggests fuzzy match for compound typo: javascript-reeact → javascript-react", () => {
    const results = suggestPlatform("javascript-reeact");
    expect(results).toContain("javascript-react");
  });

  test("suggests middle-component match: javascript-cloudflare → node-cloudflare-* (CLI-WD)", () => {
    const results = suggestPlatform("javascript-cloudflare");
    expect(results).toContain("node-cloudflare-pages");
    expect(results).toContain("node-cloudflare-workers");
  });

  test("returns empty array for garbage input", () => {
    expect(suggestPlatform("xyzgarbage")).toEqual([]);
  });

  test("returns at most 15 suggestions", () => {
    const results = suggestPlatform("javascript");
    expect(results.length).toBeLessThanOrEqual(15);
  });
});

describe("curated platform lists name platforms in the snapshot", () => {
  test("every common platform is valid", () => {
    for (const p of COMMON_PLATFORMS) {
      expect(SNAPSHOT_PLATFORM_IDS).toContain(p);
    }
  });

  test("every platform with a wizard is valid", () => {
    for (const p of WIZARD_INTEGRATIONS.flatMap((i) => i.platforms)) {
      expect(SNAPSHOT_PLATFORM_IDS).toContain(p);
    }
  });
});
