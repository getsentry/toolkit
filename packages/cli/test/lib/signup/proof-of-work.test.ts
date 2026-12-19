import { createChallenge, verifySolution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/scrypt";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  MAX_CHALLENGE_COST,
  solveSignupChallenge,
} from "../../../src/lib/signup/proof-of-work.js";

const { distribution } = vi.hoisted(() => ({ distribution: vi.fn() }));

vi.mock("@sentry/node", async (importOriginal) => {
  const original = await importOriginal<typeof import("@sentry/node")>();
  return { ...original, metrics: { ...original.metrics, distribution } };
});

const SECRET = "test-secret";

/** A challenge shaped like Sentry's, cheap enough for a unit test. */
function makeChallenge(overrides: { cost?: number; memoryCost?: number } = {}) {
  return createChallenge({
    algorithm: "SCRYPT",
    cost: overrides.cost ?? 1024,
    memoryCost: overrides.memoryCost ?? 8,
    keyLength: 32,
    counter: 3,
    deriveKey,
    hmacSignatureSecret: SECRET,
  });
}

describe("solveSignupChallenge", () => {
  afterEach(() => {
    distribution.mockReset();
  });

  test("returns a solution the server accepts", async () => {
    const challenge = await makeChallenge();
    const attempts: number[] = [];

    const proof = await solveSignupChallenge(challenge, {
      onAttempt: (n) => attempts.push(n),
    });

    expect(JSON.parse(proof.challenge)).toEqual(challenge);
    expect(attempts).toEqual([1, 2, 3, 4]);
    const result = await verifySolution({
      challenge,
      solution: { counter: 3, derivedKey: proof.derivedKey },
      deriveKey,
      hmacSignatureSecret: SECRET,
    });
    expect(result.verified).toBe(true);
    expect(distribution).toHaveBeenCalledWith(
      "signup.proof_of_work.duration_ms",
      expect.any(Number),
      { attributes: { result: "solved" } },
    );
  });

  test("refuses a challenge above the cost limit without solving it", async () => {
    const challenge = await makeChallenge();
    challenge.parameters.cost = MAX_CHALLENGE_COST * 2;
    let attempts = 0;

    await expect(
      solveSignupChallenge(challenge, { onAttempt: () => (attempts += 1) }),
    ).rejects.toThrow("won't solve");
    expect(attempts).toBe(0);
  });

  test.each([
    ["algorithm", "SHA-256"],
    ["memoryCost", 1024],
    ["parallelism", 16],
    ["keyLength", 4096],
  ])("refuses a challenge with %s %s", async (field, value) => {
    const challenge = await makeChallenge();
    Object.assign(challenge.parameters, { [field]: value });

    await expect(solveSignupChallenge(challenge)).rejects.toThrow(
      "won't solve",
    );
  });

  test("gives up after the timeout", async () => {
    const challenge = await makeChallenge();
    challenge.parameters.keyPrefix = "ff".repeat(16);

    await expect(
      solveSignupChallenge(challenge, { timeoutMs: 50 }),
    ).rejects.toThrow("took too long");
    expect(distribution).toHaveBeenCalledWith(
      "signup.proof_of_work.duration_ms",
      expect.any(Number),
      { attributes: { result: "timeout" } },
    );
  });
});
