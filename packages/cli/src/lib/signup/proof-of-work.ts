/**
 * Solve the proof-of-work challenge that Sentry's signup endpoint asks for in
 * place of a captcha.
 *
 * Challenges come from `POST /api/0/signup/challenge/` in ALTCHA v2's format
 * (scrypt, deterministic effort), so `altcha-lib` solves them as-is.
 *
 * @module
 */

import { metrics } from "@sentry/node";
import type { Challenge, ChallengeParameters } from "altcha-lib";
import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/scrypt";
import { CliError, TimeoutError } from "../errors.js";
import { withTracingSpan } from "../telemetry.js";

/**
 * The most work the CLI agrees to do. Sentry's challenges are well below these
 * (scrypt N=16384, r=8); the limits keep a hostile or misconfigured server from
 * hanging the CLI or using gigabytes of memory.
 */
export const MAX_CHALLENGE_COST = 65_536;
export const MAX_CHALLENGE_MEMORY_COST = 8;
export const MAX_CHALLENGE_PARALLELISM = 2;
export const MAX_CHALLENGE_KEY_LENGTH = 64;

/** Give up after this long. Sentry's challenges take a few seconds. */
export const SOLVE_TIMEOUT_MS = 60_000;

/** A solved challenge, as the signup endpoint's `proofOfWork` field takes it. */
export type ProofOfWork = {
  /** The challenge exactly as the server sent it, as a JSON string. */
  challenge: string;
  derivedKey: string;
};

function isPositiveIntegerAtMost(
  value: number | undefined,
  max: number,
): boolean {
  return (
    value !== undefined && Number.isInteger(value) && value > 0 && value <= max
  );
}

/** Throw unless the challenge is one the CLI is willing to solve. */
export function assertSolvableChallenge(parameters: ChallengeParameters): void {
  const allowed =
    parameters.algorithm === "SCRYPT" &&
    isPositiveIntegerAtMost(parameters.cost, MAX_CHALLENGE_COST) &&
    isPositiveIntegerAtMost(parameters.memoryCost, MAX_CHALLENGE_MEMORY_COST) &&
    isPositiveIntegerAtMost(
      parameters.parallelism ?? 1,
      MAX_CHALLENGE_PARALLELISM,
    ) &&
    isPositiveIntegerAtMost(parameters.keyLength, MAX_CHALLENGE_KEY_LENGTH);
  if (!allowed) {
    throw new CliError(
      "Sentry sent a signup challenge the CLI won't solve. Update the CLI and try again.",
    );
  }
}

/**
 * Solve a signup challenge.
 *
 * `onAttempt` runs after each key derivation with the number tried so far, for
 * progress output. Records how long solving took, so the server's difficulty
 * can be tuned against real machines.
 */
export async function solveSignupChallenge(
  challenge: Challenge,
  options: { onAttempt?: (attempts: number) => void; timeoutMs?: number } = {},
): Promise<ProofOfWork> {
  assertSolvableChallenge(challenge.parameters);

  return await withTracingSpan(
    "solve signup challenge",
    "signup.proof_of_work",
    async (span) => {
      const startedAt = performance.now();
      let attempts = 0;
      const solution = await solveChallenge({
        challenge,
        deriveKey: async (parameters, salt, password) => {
          const result = await deriveKey(parameters, salt, password);
          attempts += 1;
          options.onAttempt?.(attempts);
          return result;
        },
        timeout: options.timeoutMs ?? SOLVE_TIMEOUT_MS,
      });
      const result = solution === null ? "timeout" : "solved";
      span.setAttribute("signup.proof_of_work.attempts", attempts);
      span.setAttribute("signup.proof_of_work.result", result);
      metrics.distribution(
        "signup.proof_of_work.duration_ms",
        performance.now() - startedAt,
        { attributes: { result } },
      );
      if (solution === null) {
        throw new TimeoutError(
          "Solving the signup challenge took too long. Try again.",
        );
      }
      return {
        challenge: JSON.stringify(challenge),
        derivedKey: solution.derivedKey,
      };
    },
    { "signup.proof_of_work.cost": challenge.parameters.cost },
  );
}
