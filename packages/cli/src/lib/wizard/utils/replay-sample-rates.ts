/**
 * Session Replay sample rates that the wizards write into the SDK setup,
 * as Sentry picks them for the organization's plan
 * (`GET /organizations/{org}/sdk-defaults/`).
 *
 * A plan with only the included replays and no pay-as-you-go budget for them
 * would spend those replays on random sessions at a session rate of `0.1`, and
 * then drop the replays of sessions with an error. Sentry returns a session
 * rate of `0` for those plans, so every included replay goes to a session with
 * an error. Self-hosted and a failed lookup keep `0.1`.
 */

import { getOrganizationSdkDefaults } from "../../api/organizations.js";
import { logger } from "../../logger.js";

const log = logger.withTag("wizard");

/** Session and on-error sample rates for Session Replay. */
export type ReplaySampleRates = {
  /** Share of all sessions to record. */
  sessionSampleRate: number;
  /** Share of sessions with an error to record. */
  onErrorSampleRate: number;
};

/** Rates for plans with replay volume to spare, and when the plan is unknown. */
export const DEFAULT_REPLAY_SAMPLE_RATES: ReplaySampleRates = {
  sessionSampleRate: 0.1,
  onErrorSampleRate: 1.0,
};

/**
 * Format a sample rate as the templates write it: a float literal such as
 * `0.0`, `0.1`, or `1.0`, which Kotlin, Swift, and Dart need too.
 *
 * @param rate - Sample rate between 0 and 1
 */
export function formatSampleRate(rate: number): string {
  return Number.isInteger(rate) ? rate.toFixed(1) : String(rate);
}

/**
 * The comment a template writes above a session rate of `0`, in place of its
 * own, one line per array entry.
 *
 * @param indent - Indentation before each comment line
 * @param marker - Comment marker of the template's language
 */
export function getOnErrorOnlyComment(indent: string, marker = "//"): string {
  return [
    "Record replays only for sessions with an error, so your plan's included",
    "replays go to errors. Raise this once you add replay volume to also",
    "record full sessions.",
  ]
    .map((line) => `${indent}${marker} ${line}`)
    .join("\n");
}

/**
 * The line a wizard logs about the replay rates it writes.
 *
 * @param rates - Rates the wizard writes
 * @param settings - The rates as the platform's config names them
 */
export function getReplaySettingsMessage(
  rates: ReplaySampleRates,
  settings: string,
): string {
  if (rates.sessionSampleRate === 0) {
    return `Session Replay will be enabled with on-error settings (${settings}). Only sessions with an error are recorded, so your plan's included replays go to errors.`;
  }
  return `Session Replay will be enabled with default settings (${settings}).`;
}

function isSampleRate(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1;
}

/**
 * Get the replay sample rates for an organization's plan.
 *
 * @param orgSlug - Organization the wizard sets up
 * @param selfHosted - Whether the instance is self-hosted, which has no plans
 * @returns The rates for the plan, or {@link DEFAULT_REPLAY_SAMPLE_RATES}
 *   when the plan can't be read
 */
export async function getReplaySampleRates(
  orgSlug: string,
  selfHosted: boolean,
): Promise<ReplaySampleRates> {
  if (selfHosted) {
    return DEFAULT_REPLAY_SAMPLE_RATES;
  }
  try {
    const defaults = await getOrganizationSdkDefaults(orgSlug);
    const rates = {
      sessionSampleRate: defaults.replaysSessionSampleRate,
      onErrorSampleRate: defaults.replaysOnErrorSampleRate,
    };
    if (Object.values(rates).every(isSampleRate)) {
      return rates;
    }
    log.debug("Ignoring replay sample rates outside 0 to 1", defaults);
  } catch (error) {
    // The plan only tunes a default, so a failed lookup must not stop the wizard.
    log.debug("Could not read the SDK defaults of the org", error);
  }
  return DEFAULT_REPLAY_SAMPLE_RATES;
}
