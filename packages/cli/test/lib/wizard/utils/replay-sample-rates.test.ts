/**
 * Tests for the replay sample rates the wizards pick from the org's plan.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOrganizationSdkDefaults: vi.fn(),
}));

vi.mock("../../../../src/lib/api/organizations.js", () => ({
  getOrganizationSdkDefaults: mocks.getOrganizationSdkDefaults,
}));

import { ApiError } from "../../../../src/lib/errors.js";
import {
  DEFAULT_REPLAY_SAMPLE_RATES,
  formatSampleRate,
  getOnErrorOnlyComment,
  getReplaySampleRates,
  getReplaySettingsMessage,
} from "../../../../src/lib/wizard/utils/replay-sample-rates.js";

const ON_ERROR_ONLY = { sessionSampleRate: 0, onErrorSampleRate: 1 };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getReplaySampleRates", () => {
  it("uses the defaults on self-hosted without asking for a plan", async () => {
    await expect(getReplaySampleRates("acme", true)).resolves.toEqual(
      DEFAULT_REPLAY_SAMPLE_RATES,
    );
    expect(mocks.getOrganizationSdkDefaults).not.toHaveBeenCalled();
  });

  it("uses the rates Sentry picks for the org's plan", async () => {
    mocks.getOrganizationSdkDefaults.mockResolvedValue({
      replaysSessionSampleRate: 0,
      replaysOnErrorSampleRate: 1,
    });
    await expect(getReplaySampleRates("acme", false)).resolves.toEqual(
      ON_ERROR_ONLY,
    );
    expect(mocks.getOrganizationSdkDefaults).toHaveBeenCalledWith("acme");
  });

  it("uses the defaults for rates outside 0 to 1", async () => {
    mocks.getOrganizationSdkDefaults.mockResolvedValue({
      replaysSessionSampleRate: 10,
      replaysOnErrorSampleRate: 1,
    });
    await expect(getReplaySampleRates("acme", false)).resolves.toEqual(
      DEFAULT_REPLAY_SAMPLE_RATES,
    );
  });

  it("uses the defaults when the lookup fails", async () => {
    mocks.getOrganizationSdkDefaults.mockRejectedValue(
      new ApiError("Not found", 404),
    );
    await expect(getReplaySampleRates("acme", false)).resolves.toEqual(
      DEFAULT_REPLAY_SAMPLE_RATES,
    );
  });
});

describe("formatting", () => {
  it("writes rates as float literals", () => {
    expect(formatSampleRate(0)).toBe("0.0");
    expect(formatSampleRate(0.1)).toBe("0.1");
    expect(formatSampleRate(1)).toBe("1.0");
  });

  it("writes the on-error comment with the given indent and marker", () => {
    expect(getOnErrorOnlyComment("  ", "#").split("\n")).toEqual([
      "  # Record replays only for sessions with an error, so your plan's included",
      "  # replays go to errors. Raise this once you add replay volume to also",
      "  # record full sessions.",
    ]);
  });

  it("says when only sessions with an error are recorded", () => {
    expect(
      getReplaySettingsMessage(DEFAULT_REPLAY_SAMPLE_RATES, "a: 0.1"),
    ).toBe("Session Replay will be enabled with default settings (a: 0.1).");
    expect(getReplaySettingsMessage(ON_ERROR_ONLY, "a: 0.0")).toContain(
      "on-error settings (a: 0.0). Only sessions with an error are recorded",
    );
  });
});
