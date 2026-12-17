/**
 * sentry platform view
 *
 * Show the SDK that sets up a Sentry platform: its package, latest version,
 * repository and docs, and the `sentry wizard` integration that covers it.
 */

import type { SentryContext } from "../../context.js";
import { sentry } from "../../lib/app-identity.js";
import { openInBrowser } from "../../lib/browser.js";
import { buildCommand } from "../../lib/command.js";
import { parsePlatform } from "../../lib/completion-target.js";
import { ResolutionError } from "../../lib/errors.js";
import { formatPlatformView } from "../../lib/formatters/platform.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { suggestPlatform } from "../../lib/platforms.js";
import { getPlatforms } from "../../lib/release-registry.js";
import { PlatformSchema } from "../../generated/output-schemas/platform.js";

type ViewFlags = {
  readonly web: boolean;
};

export const viewCommand = buildCommand({
  auth: false,
  docs: {
    brief: "View the SDK that sets up a Sentry platform",
    fullDescription:
      "Show the SDK that sets up a Sentry platform: its package, latest " +
      "version, repository and docs, and the `sentry wizard` integration " +
      "that covers it. The data comes from Sentry's release registry.",
    examples: [
      {
        description: "View the SDK for Next.js",
        run: "platform view javascript-nextjs",
      },
      {
        description: "Open the SDK's docs in the browser",
        run: "platform view python-django -w",
      },
      { description: "Output as JSON", run: "platform view node --json" },
    ],
  },
  output: {
    human: formatPlatformView,
    schema: PlatformSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "platform",
          brief: "Platform identifier, such as javascript-nextjs",
          parse: parsePlatform,
        },
      ],
    },
    flags: {
      web: {
        kind: "boolean",
        brief: "Open the SDK's docs in the browser",
        default: false,
      },
    },
    aliases: { w: "web" },
  },
  async *func(this: SentryContext, flags: ViewFlags, id: string) {
    const platforms = await getPlatforms();
    const platform = platforms.find((p) => p.platform === id);
    if (!platform) {
      const suggestions = suggestPlatform(
        id,
        platforms.map((p) => p.platform),
      );
      throw new ResolutionError(
        `Platform '${id}'`,
        "not found",
        sentry`platform list`,
        suggestions.slice(0, 5).map((s) => `Did you mean '${s}'?`),
      );
    }
    if (flags.web) {
      await openInBrowser(platform.docsUrl ?? undefined, "platform");
      return;
    }
    return yield new CommandOutput(platform);
  },
});
