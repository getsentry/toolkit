/**
 * sentry dsn rate-limit
 *
 * Set or remove a client key's (DSN's) rate limit.
 */

import { text } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { DsnRateLimitOutputSchema } from "../../generated/output-schemas/dsn.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { ValidationError } from "../../lib/errors.js";
import { formatDsnKey } from "../../lib/formatters/dsn.js";
import { colorTag, renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import type { DsnRateLimitOutput } from "../../output-schemas/dsn.js";
import {
  type DsnKeyArguments,
  dsnKeyPositional,
  updateDsnKey,
} from "./arguments.js";

const usageHint = () =>
  sentry`dsn rate-limit <org>/<project>/<key> <count>/<seconds>|none`;

type RateLimitFlags = { readonly json: boolean; readonly fields?: string[] };

/** Longest rate limit window Sentry accepts, in seconds (one day). */
const MAX_RATE_LIMIT_WINDOW = 86_400;

/** A rate limit to set, or `null` to remove it. */
type RateLimit = { readonly count: number; readonly window: number } | null;

const RATE_LIMIT_RE = /^(\d+)\s*\/\s*(\d+)$/;

/** Why the command reports a rate limit Sentry did not save. */
const RATE_LIMIT_NOT_SAVED =
  "Sentry did not save the rate limit, which needs a plan with DSN rate limits.";

/**
 * Parse `<count>/<seconds>`, or `none` to remove the rate limit.
 *
 * @throws {ValidationError} For anything else, or a count or window Sentry
 *   would not apply
 */
function parseRateLimit(value: string): RateLimit {
  const trimmed = value.trim();
  if (trimmed.toLowerCase() === "none") {
    return null;
  }
  const match = RATE_LIMIT_RE.exec(trimmed);
  const count = Number(match?.[1]);
  const window = Number(match?.[2]);
  if (!match || count < 1) {
    // Sentry saves a zero count but serializes it as no limit
    throw new ValidationError(
      `Invalid rate limit '${value}'. Pass <count>/<seconds>, such as 1000/3600, or none to remove it.`,
      "rate-limit",
    );
  }
  if (window < 1 || window > MAX_RATE_LIMIT_WINDOW) {
    throw new ValidationError(
      `The rate limit window must be from 1 to ${MAX_RATE_LIMIT_WINDOW} seconds (got ${window}).`,
      "rate-limit",
    );
  }
  return { count, window };
}

/**
 * Whether Sentry kept the old rate limit. It answers 200 and ignores rate
 * limit changes when the project's plan has no per-key rate limits.
 */
function rateLimitIgnored(
  requested: RateLimit,
  saved: DsnRateLimitOutput["rateLimit"],
): boolean {
  return requested === null
    ? saved !== null
    : saved === null ||
        saved.count !== requested.count ||
        saved.window !== requested.window;
}

/** The saved key, then the change Sentry did not save, as `cli upgrade` shows it. */
function formatRateLimited(result: DsnRateLimitOutput): string {
  const warnings = (result.warnings ?? []).map(
    (warning) => `${colorTag("yellow", "⚠")} ${text(warning)}`,
  );
  const key = formatDsnKey(result, "DSN rate limit updated");
  return warnings.length > 0
    ? `${key}\n\n${renderMarkdown(warnings.join("\n"))}`
    : key;
}

export const rateLimitCommand = buildCommand({
  docs: {
    brief: "Set or remove a DSN's rate limit",
    fullDescription:
      "Limit how many events Sentry accepts with a client key (DSN) per " +
      "window: `<count>/<seconds>`, with a window of up to 86400 seconds " +
      "(one day), or `none` to remove the limit.\n\n" +
      "Name the key by its ID, its name, or its public DSN, as `dsn list` " +
      "prints it: `<org>/<project>/<key>`, or `<key>` alone in a project the " +
      "CLI detects.\n\n" +
      "Rate limits need a plan that includes DSN rate limits. Sentry " +
      "ignores them otherwise, and the JSON output lists the change under " +
      "`warnings`.\n\n" +
      "Needs the project:write scope.",
    examples: [
      {
        description: "Accept at most 1000 events per hour",
        run: "dsn rate-limit my-org/my-project/Production 1000/3600",
      },
      {
        description: "Remove the rate limit",
        run: "dsn rate-limit my-org/my-project/Production none",
      },
    ],
  },
  output: {
    human: formatRateLimited,
    schema: DsnRateLimitOutputSchema,
  },
  parameters: {
    positional: dsnKeyPositional({
      command: "dsn rate-limit",
      usageHint,
      placeholder: "org/project/key limit",
      brief:
        "[<org>/<project>/]<key-id-or-name> or <dsn>, then <count>/<seconds> or none",
      value: { label: "Rate limit", parse: parseRateLimit },
    }),
    flags: {},
  },
  async *func(
    this: SentryContext,
    _flags: RateLimitFlags,
    target: DsnKeyArguments<RateLimit>,
  ) {
    const resolved = await target.resolved;
    const requested = resolved.value;
    const saved = await updateDsnKey(resolved, {
      // Sentry removes the limit when either field is null
      rateLimit: requested ?? { count: null, window: null },
    });
    yield new CommandOutput<DsnRateLimitOutput>(
      rateLimitIgnored(requested, saved.rateLimit)
        ? { ...saved, warnings: [RATE_LIMIT_NOT_SAVED] }
        : saved,
    );
  },
});
