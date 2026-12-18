/**
 * sentry platform set
 *
 * Change a project's platform.
 */

import type { SentryContext } from "../../context.js";
import { SentryProjectSchema } from "../../generated/output-schemas/project.js";
import { updateProject } from "../../lib/api-client.js";
import { buildCommand } from "../../lib/command.js";
import { parsePlatform } from "../../lib/completion-target.js";
import { ValidationError } from "../../lib/errors.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { suggestPlatform } from "../../lib/platforms.js";
import { getPlatformIds } from "../../lib/release-registry.js";
import {
  type ProjectBoundTarget,
  projectBoundTarget,
} from "../../lib/target-positional.js";
import type { SentryProject } from "../../types/index.js";
import { formatUpdatedProject } from "../project/updated.js";

type SetFlags = { readonly json: boolean; readonly fields?: string[] };

/**
 * Check a platform against the release registry's list, like `project
 * create`.
 *
 * @throws {ValidationError} For an unknown platform, with close matches
 */
async function assertValidPlatform(platform: string): Promise<void> {
  const platforms = await getPlatformIds();
  if (platforms.includes(platform)) {
    return;
  }
  const suggestions = suggestPlatform(platform, platforms);
  const hint =
    suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : "";
  throw new ValidationError(
    `Unknown platform '${platform}'.${hint}`,
    "platform",
  );
}

export const setCommand = buildCommand({
  docs: {
    brief: "Change a project's platform",
    fullDescription:
      "Change the platform of a project, which picks its setup guides and " +
      "icon. List the platforms with `sentry platform list`.",
    examples: [
      {
        description: "Change the platform",
        run: "platform set javascript-nextjs my-org/web",
      },
    ],
  },
  output: {
    human: (project: SentryProject) =>
      formatUpdatedProject(`Changed the platform of ${project.slug}`, project),
    schema: SentryProjectSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "platform",
          brief: "New platform, e.g. python-django",
          parse: parsePlatform,
        },
        {
          placeholder: "org/project",
          brief: "<org>/<project> or <project> (search across orgs)",
          parse: projectBoundTarget,
        },
      ],
    },
  },
  async *func(
    this: SentryContext,
    _flags: SetFlags,
    platform: string,
    target: ProjectBoundTarget,
  ) {
    await assertValidPlatform(platform);
    const { org, project } = await target.resolved;
    yield new CommandOutput(await updateProject(org, project, { platform }));
  },
});
