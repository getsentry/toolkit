/**
 * sentry project unlink
 *
 * Remove the link between a project and a repository, such as one the CLI
 * added after it found the project from a DSN (see `repository-link.ts`).
 */

import { inlineCode } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { ProjectUnlinkOutputSchema } from "../../generated/output-schemas/project.js";
import {
  findSentryRepository,
  listRepositoryLinks,
  unlinkProjectFromRepository,
} from "../../lib/api/repositories.js";
import { parseText } from "../../lib/completion-target.js";
import { clearRepoProjectCache } from "../../lib/db/repo-project-cache.js";
import { ValidationError } from "../../lib/errors.js";
import { renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { logger } from "../../lib/logger.js";
import {
  buildDeleteCommand,
  confirmByTyping,
  isConfirmationBypassed,
} from "../../lib/mutate-command.js";
import { rememberUnlink } from "../../lib/repository-link.js";
import {
  type ProjectBoundTarget,
  projectBoundTarget,
} from "../../lib/target-positional.js";
import type { ProjectUnlinkOutput } from "../../output-schemas/project.js";

const log = logger.withTag("project.unlink");

type UnlinkFlags = {
  readonly yes: boolean;
  readonly force: boolean;
  readonly "dry-run": boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

function formatProjectUnlinked(result: ProjectUnlinkOutput): string {
  const project = inlineCode(`${result.org}/${result.project}`);
  const repository = inlineCode(result.repository);
  return renderMarkdown(
    result.dryRun
      ? `Would unlink project ${project} from repository ${repository}. (dry run)`
      : `Unlinked project ${project} from repository ${repository}.`,
  );
}

/**
 * Find the project's link to a repository, given as Sentry names it or as
 * `owner/repo` from its URL. The two differ on GitLab, and links only have
 * the name.
 *
 * @throws {ValidationError} When the project has no link to the repository
 */
async function findLink(org: string, project: string, repository: string) {
  const links = await listRepositoryLinks(org, project);
  const named = links.find(
    ({ repoName }) => repoName.toLowerCase() === repository.toLowerCase(),
  );
  if (named) {
    return named;
  }
  const { match } =
    links.length > 0 ? await findSentryRepository(org, repository) : {};
  const link = links.find(({ repositoryId }) => repositoryId === match?.id);
  if (!link) {
    const names = links.map(({ repoName }) => repoName).join(", ") || "none";
    throw new ValidationError(
      `Project '${org}/${project}' is not linked to repository '${repository}'. Linked repositories: ${names}.`,
    );
  }
  return link;
}

export const unlinkCommand = buildDeleteCommand({
  docs: {
    brief: "Unlink a repository from a project",
    fullDescription:
      "Remove the link between a project and a repository. The repository " +
      "stays in your organization, and the CLI on this machine does not link " +
      "the two again.\n\n" +
      "Sentry refuses to remove a link that has code mappings or Seer " +
      "settings, because they would be deleted with it.\n\n" +
      "Requires an explicit target — auto-detection is disabled for safety.",
    examples: [
      {
        description: "Unlink a repository (prompts for confirmation)",
        run: "project unlink my-org/web my-org/web-app",
      },
      {
        description: "Unlink without confirmation",
        run: "project unlink my-org/web my-org/web-app --yes",
      },
      {
        description: "Preview the change",
        run: "project unlink my-org/web my-org/web-app --dry-run",
      },
    ],
  },
  output: {
    human: formatProjectUnlinked,
    schema: ProjectUnlinkOutputSchema,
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
          placeholder: "repository",
          brief: "Repository name, such as owner/repo",
          parse: parseText,
        },
      ],
    },
  },
  async *func(
    this: SentryContext,
    flags: UnlinkFlags,
    target: ProjectBoundTarget,
    repository: string,
  ) {
    const { org, project } = await target.resolved;
    const link = await findLink(org, project, repository);
    const result = { org, project, repository: link.repoName };

    if (flags["dry-run"]) {
      yield new CommandOutput({ ...result, dryRun: true });
      return;
    }

    if (!isConfirmationBypassed(flags)) {
      const confirmed = await confirmByTyping(
        link.repoName,
        `Type '${link.repoName}' to unlink it from ${org}/${project}:`,
      );
      if (!confirmed) {
        log.info("Cancelled.");
        return;
      }
    }

    await unlinkProjectFromRepository(org, project, link.repositoryId);
    try {
      rememberUnlink(link.projectId, link.repositoryId);
      clearRepoProjectCache();
    } catch (error) {
      log.warn("Could not save the unlink here, so the CLI may link it again");
      log.debug("Saving the unlink failed", error);
    }
    yield new CommandOutput(result);
    return;
  },
});
