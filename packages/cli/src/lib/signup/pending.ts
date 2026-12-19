/**
 * The signup waiting for its emailed code, between `sentry auth signup` and
 * `sentry auth signup verify` in the non-interactive two-step mode.
 *
 * @module
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { looseObject, safeParse, string } from "valibot";
import { ensureConfigDir, getConfigDir } from "../db/index.js";
import { safeParseJson } from "../db/json.js";

const PENDING_SIGNUP_FILE = "pending-signup.json";

const PendingSignupSchema = looseObject({
  host: string(),
  email: string(),
  verificationId: string(),
  expiresAt: string(),
});

export type PendingSignup = {
  host: string;
  email: string;
  verificationId: string;
  /** When Sentry drops the pending signup and its code (ISO 8601). */
  expiresAt: string;
};

function pendingSignupPath(): string {
  return join(getConfigDir(), PENDING_SIGNUP_FILE);
}

/** Remember a signup until its code is verified. Owner-readable only. */
export function savePendingSignup(pending: PendingSignup): void {
  ensureConfigDir();
  writeFileSync(pendingSignupPath(), JSON.stringify(pending), { mode: 0o600 });
}

/** The signup waiting for a code, if there is one. */
export function loadPendingSignup(): PendingSignup | undefined {
  const path = pendingSignupPath();
  if (!existsSync(path)) {
    return;
  }
  const parsed = safeParse(
    PendingSignupSchema,
    safeParseJson(readFileSync(path, "utf-8")),
  );
  return parsed.success ? parsed.output : undefined;
}

export function clearPendingSignup(): void {
  rmSync(pendingSignupPath(), { force: true });
}
