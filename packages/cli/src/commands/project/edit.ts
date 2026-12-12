/**
 * sentry project edit
 *
 * Rename a project, change its slug, or change its platform.
 */

import { inlineCode, text } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { type ProjectUpdate, updateProject } from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { parsePlatform, parseText } from "../../lib/completion-target.js";
import { ValidationError } from "../../lib/errors.js";
import { mdKvTable, renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { isValidPlatform, suggestPlatform } from "../../lib/platforms.js";
import {
  type ProjectBoundTarget,
  projectBoundTarget,
} from "../../lib/target-positional.js";
import type { SentryProject } from "../../types/index.js";
import { ProjectEditOutputSchema } from "../../generated/output-schemas/project.js";

type EditFlags = {
  readonly name?: string;
  readonly slug?: string;
  readonly platform?: string;
  readonly json: boolean;
  readonly fields?: string[];
};

function formatProjectEdited(project: SentryProject): string {
  const rows: [string, string][] = [
    ["Slug", inlineCode(project.slug)],
    ["Name", text(project.name)],
    ["Platform", project.platform ? inlineCode(project.platform) : "—"],
  ];
  return renderMarkdown(
    `## Updated project ${text(project.slug)}\n\n${mdKvTable(rows)}`,
  );
}

/**
 * Collect the fields to change from the flags.
 *
 * @throws {ValidationError} When no field is given, or the platform is unknown
 */
function buildUpdate(flags: EditFlags): ProjectUpdate {
  const update: ProjectUpdate = {};
  if (flags.name !== undefined) {
    update.name = flags.name;
  }
  if (flags.slug !== undefined) {
    update.slug = flags.slug;
  }
  if (flags.platform !== undefined) {
    if (!isValidPlatform(flags.platform)) {
      const suggestions = suggestPlatform(flags.platform);
      const hint =
        suggestions.length > 0
          ? ` Did you mean: ${suggestions.join(", ")}?`
          : "";
      throw new ValidationError(
        `Unknown platform '${flags.platform}'.${hint}`,
        "platform",
      );
    }
    update.platform = flags.platform;
  }
  if (Object.keys(update).length === 0) {
    throw new ValidationError(
      "Nothing to change. Pass --name, --slug, or --platform.",
    );
  }
  return update;
}

export const editCommand = buildCommand({
  docs: {
    brief: "Rename a project or change its slug or platform",
    fullDescription:
      "Change a project's name, slug, or platform.\n\n" +
      "A new slug must be unique in the organization. Events keep flowing: " +
      "DSNs don't contain the slug. Update scripts and configs that name the " +
      "project by its old slug, such as `.sentryclirc` or `SENTRY_PROJECT`.",
    examples: [
      {
        description: "Rename a project",
        run: 'project edit my-org/web --name "Web Frontend"',
      },
      {
        description: "Change the slug",
        run: "project edit my-org/web --slug web-frontend",
      },
      {
        description: "Change the platform",
        run: "project edit my-org/web --platform javascript-nextjs",
      },
    ],
  },
  output: {
    human: formatProjectEdited,
    schema: ProjectEditOutputSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "org/project",
          brief: "<org>/<project> or <project> (search across orgs)",
          parse: projectBoundTarget,
          optional: true,
        },
      ],
    },
    flags: {
      name: {
        kind: "parsed",
        parse: parseText,
        brief: "New display name",
        optional: true,
      },
      slug: {
        kind: "parsed",
        parse: parseText,
        brief: "New slug, unique in the organization",
        optional: true,
      },
      platform: {
        kind: "parsed",
        parse: parsePlatform,
        brief: "New platform, e.g. python-django",
        optional: true,
      },
    },
  },
  async *func(
    this: SentryContext,
    flags: EditFlags,
    target: ProjectBoundTarget,
  ) {
    const update = buildUpdate(flags);
    const { org, project } = await target.resolved;

    const updated = await updateProject(org, project, update);

    yield new CommandOutput(updated);
    if (update.slug !== undefined && updated.slug !== project) {
      return {
        hint: `The project is now ${org}/${updated.slug}: ${sentry`project view ${org}/${updated.slug}`}`,
      };
    }
    return;
  },
});
