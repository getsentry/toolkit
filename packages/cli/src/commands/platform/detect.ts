/**
 * sentry platform detect
 *
 * Find the Sentry platforms of the apps in a directory from its files and
 * dependency manifests, with the SDK and wizard that set each one up.
 */

import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { SentryContext } from "../../context.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { parseDirectoryPath } from "../../lib/completion-target.js";
import { ValidationError } from "../../lib/errors.js";
import { formatPlatformDetect } from "../../lib/formatters/platform.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import {
  detectPlatforms,
  localFileSource,
} from "../../lib/platform-detect/detect.js";
import { getPlatforms } from "../../lib/release-registry.js";
import { PlatformDetectSchema } from "../../generated/output-schemas/platform.js";
import type { PlatformDetectOutput } from "../../output-schemas/platform.js";

export const detectCommand = buildCommand({
  auth: false,
  docs: {
    brief: "Detect the Sentry platforms of the apps in a directory",
    fullDescription:
      "Find the apps in a directory and the Sentry platforms each may run " +
      "on, from its files and dependency manifests. Each app lists the " +
      "platforms it runs on, which can be more than one (SvelteKit on " +
      "Cloudflare Workers), and every candidate considered. Each candidate has a " +
      "confidence from a model fitted on public repositories, a level " +
      "(high, medium, low), the evidence it rests on, and the SDK package " +
      "and `sentry wizard` integration that set it up. Each app also lists " +
      "the Sentry SDKs it already depends on.\n\n" +
      "Reads local files only: no login, network, or LLM call, except for " +
      "the release registry's platform list, which falls back to the copy " +
      "bundled with the CLI.",
    examples: [
      { description: "Detect the current directory", run: "platform detect" },
      {
        description: "Detect another directory, as JSON",
        run: "platform detect ./apps/web --json",
      },
    ],
  },
  output: {
    human: formatPlatformDetect,
    schema: PlatformDetectSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "path",
          brief: "Directory to search (default: the current directory)",
          parse: parseDirectoryPath,
          optional: true,
        },
      ],
    },
  },
  async *func(this: SentryContext, _flags: object, path?: string) {
    const root = resolve(this.cwd, path ?? ".");
    const info = await stat(root).catch(() => undefined);
    if (!info?.isDirectory()) {
      throw new ValidationError(
        `'${path ?? root}' is not a directory.`,
        "path",
      );
    }
    const [apps, platforms] = await Promise.all([
      localFileSource(root).then(detectPlatforms),
      getPlatforms(),
    ]);
    const byId = new Map(platforms.map((p) => [p.platform, p]));
    const result: PlatformDetectOutput = {
      path: root,
      apps: apps.map((app) => ({
        path: app.path,
        platforms: [...app.platforms],
        sentrySdks: [...app.sentrySdks],
        candidates: app.candidates.map((c) => {
          const platform = byId.get(c.platform);
          return {
            platform: c.platform,
            sdk: platform?.sdk ?? null,
            package: platform?.package ?? null,
            wizard: platform?.wizard ?? null,
            confidence: Math.round(c.confidence * 100) / 100,
            level: c.level,
            evidence: [...c.evidence],
          };
        }),
      })),
    };
    yield new CommandOutput(result);
    return {
      hint:
        result.apps.length > 0
          ? `Create a project for an app with '${sentry`project create <name>:<platform>`}'.`
          : undefined,
    };
  },
});
