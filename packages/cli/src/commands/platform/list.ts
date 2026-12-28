/**
 * sentry platform list
 *
 * List every Sentry platform identifier with the SDK and wizard that set it
 * up, from Sentry's release registry. `sentry project create`'s
 * missing/invalid platform error points here for the full list, beyond the
 * curated "Common platforms" subset it shows inline.
 *
 * Usage:
 *   sentry platform list                 → list all valid platforms
 *   sentry platforms                     → shortcut for the above
 *   sentry platform list --search python → filter by substring
 */

import type { SentryContext } from "../../context.js";
import { buildCommand } from "../../lib/command.js";
import { parsePlatform } from "../../lib/completion-target.js";
import { OutputError } from "../../lib/errors.js";
import { formatPlatformList } from "../../lib/formatters/platform.js";
import { arrayOf, CommandOutput } from "../../lib/formatters/output.js";
import { getPlatforms } from "../../lib/release-registry.js";
import { PlatformSchema } from "../../generated/output-schemas/platform.js";

type PlatformsFlags = {
  readonly search?: string;
};

export const listCommand = buildCommand({
  auth: false,
  docs: {
    brief: "List all valid Sentry platform identifiers",
    fullDescription:
      "List every valid Sentry platform identifier — the full set behind " +
      "`sentry project create <name>:<platform>` — with the SDK, package, " +
      "and `sentry wizard` integration that set it up. The list comes from " +
      "Sentry's release registry, or from the copy this CLI was built with " +
      "when the registry can't be reached. Use --search to filter.",
    examples: [
      {
        description: "List all valid Sentry platform identifiers",
        run: "platform list",
      },
      {
        description: "Filter by substring",
        run: "platform list --search python",
      },
      { description: "Output as JSON", run: "platform list --json" },
    ],
  },
  output: {
    human: formatPlatformList,
    schema: arrayOf(PlatformSchema),
  },
  parameters: {
    flags: {
      search: {
        kind: "parsed",
        parse: parsePlatform,
        brief: "Filter platforms by substring",
        optional: true,
      },
    },
    aliases: { q: "search" },
  },
  async *func(this: SentryContext, flags: PlatformsFlags) {
    const platforms = await getPlatforms();
    if (!flags.search) {
      return yield new CommandOutput(platforms);
    }

    const term = flags.search.toLowerCase();
    const matches = platforms.filter((p) =>
      p.platform.toLowerCase().includes(term),
    );
    if (matches.length === 0) {
      // No matches genuinely means nothing found for this search — exit non-zero,
      // same as `sentry schema --search` with zero results (grep-style semantics).
      throw new OutputError([] satisfies readonly string[]);
    }

    return yield new CommandOutput(matches);
  },
});
