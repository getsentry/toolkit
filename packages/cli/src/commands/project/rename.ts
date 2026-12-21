/**
 * sentry project rename
 *
 * Change a project's slug.
 */

import type { SentryContext } from "../../context.js";
import { SentryProjectSchema } from "../../generated/output-schemas/project.js";
import { updateProject } from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { parseText } from "../../lib/completion-target.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import {
  type ProjectBoundTarget,
  projectBoundTarget,
} from "../../lib/target-positional.js";
import type { SentryProject } from "../../types/index.js";
import { formatUpdatedProject } from "./updated.js";

type RenameFlags = { readonly json: boolean; readonly fields?: string[] };

export const renameCommand = buildCommand({
  docs: {
    brief: "Rename a project",
    fullDescription:
      "Give a project a new slug. Sentry sets its name to the slug too, as " +
      "`project create` does.\n\n" +
      "The slug must be unique in the organization: lowercase letters, " +
      "numbers, hyphens, and underscores. Events keep flowing, since DSNs " +
      "don't contain the slug, and Sentry redirects links that use the old " +
      "one. Update scripts and configs that name the project by its old " +
      "slug, such as `.sentryclirc` or `SENTRY_PROJECT`.",
    examples: [
      {
        description: "Rename a project",
        run: "project rename my-org/web web-frontend",
      },
    ],
  },
  output: {
    human: (project: SentryProject) =>
      formatUpdatedProject(`Renamed project to ${project.slug}`, project),
    schema: SentryProjectSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "org/project",
          brief: "<org>/<project> or <project> (search across orgs)",
          parse: projectBoundTarget,
        },
        {
          placeholder: "new-slug",
          brief: "The project's new slug",
          parse: parseText,
        },
      ],
    },
  },
  async *func(
    this: SentryContext,
    _flags: RenameFlags,
    target: ProjectBoundTarget,
    newSlug: string,
  ) {
    const { org, project } = await target.resolved;
    const updated = await updateProject(org, project, {
      slug: newSlug,
      name: newSlug,
    });
    yield new CommandOutput(updated);
    return {
      hint: `View it: ${sentry`project view ${org}/${updated.slug}`}`,
    };
  },
});
