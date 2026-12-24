/**
 * sentry project delete
 *
 * Permanently delete a Sentry project.
 *
 * ## Flow
 *
 * 1. Parse target arg → extract org/project (e.g., "acme/my-app" or "my-app")
 * 2. Verify the project exists via `getProject` (also displays its name)
 * 3. Prompt for confirmation by typing `org/project` (unless --yes is passed)
 * 4. Call `deleteProject` API
 * 5. Display result
 *
 * Safety measures:
 * - Uses `buildDeleteCommand` — auto-injects `--yes`/`--force`/`--dry-run`
 *   flags and enforces the non-interactive guard before `func()` runs
 * - No auto-detect mode: `buildDeleteCommand` marks the command destructive,
 *   so an omitted target fails before `func()` runs
 * - Type-out confirmation via `confirmByTyping` (unless --yes/--force)
 */

import type { SentryContext } from "../../context.js";
import { ProjectDeleteOutputSchema } from "../../generated/output-schemas/project.js";
import type { ProjectDeleteOutputSchema as ProjectDeleteOutputSchemaSource } from "../../output-schemas/project.js";
import type { InferOutput } from "valibot";
import {
  deleteProject,
  getOrganization,
  getProject,
} from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { getCachedOrgRole } from "../../lib/db/regions.js";
import { ApiError } from "../../lib/errors.js";
import {
  formatProjectDeleted,
  type ProjectDeleteResult,
} from "../../lib/formatters/human.js";
import { filterFieldsIfSet } from "../../lib/formatters/json.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { logger } from "../../lib/logger.js";
import {
  buildDeleteCommand,
  confirmByTyping,
  isConfirmationBypassed,
} from "../../lib/mutate-command.js";
import { buildProjectUrl } from "../../lib/sentry-web-urls.js";
import {
  type ProjectBoundTarget,
  projectBoundTarget,
} from "../../lib/target-positional.js";

const log = logger.withTag("project.delete");

/**
 * Build an actionable 403 error by checking the user's org role.
 *
 * - member/billing → tell them they need a higher role
 * - manager/owner/admin → suggest checking token scope
 * - unknown/fetch failure → generic message covering both cases
 *
 * Never suggests `sentry auth login` — re-authenticating via OAuth won't
 * change permissions. The issue is either an insufficient org role or
 * a custom auth token missing the `project:admin` scope.
 */
async function buildPermissionError(
  orgSlug: string,
  projectSlug: string,
): Promise<ApiError> {
  const label = `'${orgSlug}/${projectSlug}'`;
  const rolesWithAccess = "Manager, Owner, or Admin";

  // Try the org cache first (populated by listOrganizations), then fall back
  // to a fresh API call. The cache avoids an extra HTTP round-trip when the
  // org listing has already been fetched during this session.
  let orgRole = getCachedOrgRole(orgSlug);
  if (!orgRole) {
    try {
      const org = await getOrganization(orgSlug);
      const rawRole = (org as Record<string, unknown>)["orgRole"];
      orgRole = typeof rawRole === "string" ? rawRole : undefined;
    } catch (error) {
      // Fall through to generic message
      log.debug("Failed to fetch org role for permission hint", {
        orgSlug,
        error,
      });
    }
  }

  const normalizedRole = orgRole?.trim().toLowerCase();

  if (normalizedRole && ["member", "billing"].includes(normalizedRole)) {
    return new ApiError(
      `Permission denied: cannot delete ${label}.\n\n` +
        `Your organization role is '${normalizedRole}'. ` +
        `Project deletion requires a ${rolesWithAccess} role.\n` +
        "  Contact an org admin to change your role or delete the project for you.",
      403,
    );
  }

  if (
    normalizedRole &&
    ["manager", "owner", "admin"].includes(normalizedRole)
  ) {
    return new ApiError(
      `Permission denied: cannot delete ${label}.\n\n` +
        `Your org role ('${normalizedRole}') should have permission. ` +
        "If using a custom auth token, ensure it includes the 'project:admin' scope.",
      403,
    );
  }

  return new ApiError(
    `Permission denied: cannot delete ${label}.\n\n` +
      `This requires a ${rolesWithAccess} role, or a token with the 'project:admin' scope.\n` +
      `  Check your role:  ${sentry`org view ${orgSlug}`}`,
    403,
  );
}

/** Build a result object for both dry-run and actual deletion */
function buildResult(
  orgSlug: string,
  project: { slug: string; name: string },
  dryRun?: boolean,
): ProjectDeleteResult {
  return {
    orgSlug,
    projectSlug: project.slug,
    projectName: project.name,
    url: buildProjectUrl(orgSlug, project.slug),
    dryRun,
  };
}

type DeleteFlags = {
  readonly yes: boolean;
  readonly force: boolean;
  readonly "dry-run": boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

export const deleteCommand = buildDeleteCommand({
  docs: {
    brief: "Delete a project",
    fullDescription:
      "Permanently delete a Sentry project. This action cannot be undone.\n\n" +
      "Requires explicit target — auto-detection is disabled for safety.",
    examples: [
      {
        description: "Delete a project (prompts for confirmation)",
        run: "project delete my-org/old-project",
      },
      {
        description: "Delete without confirmation",
        run: "project delete my-org/old-project --yes",
      },
      {
        description: "Preview the deletion",
        run: "project delete my-org/old-project --dry-run",
      },
    ],
  },
  output: {
    human: formatProjectDeleted,
    jsonTransform: (
      result: ProjectDeleteResult,
      fields?: string[],
    ): Partial<InferOutput<typeof ProjectDeleteOutputSchemaSource>> =>
      filterFieldsIfSet(
        result.dryRun
          ? {
              dryRun: true,
              org: result.orgSlug,
              project: result.projectSlug,
              name: result.projectName,
              url: result.url,
            }
          : {
              deleted: true,
              org: result.orgSlug,
              project: result.projectSlug,
            },
        fields,
      ),
    schema: ProjectDeleteOutputSchema,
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
      ],
    },
  },
  async *func(
    this: SentryContext,
    flags: DeleteFlags,
    target: ProjectBoundTarget,
  ) {
    const resolved = await target.resolved;
    const { org: orgSlug, project: projectSlug } = resolved;

    // Use already-fetched project data from project-search, or fetch for
    // explicit/auto-detect paths (also verifies the project exists)
    const project =
      resolved.projectData ?? (await getProject(orgSlug, projectSlug));

    // Dry-run mode: show what would be deleted without deleting it
    if (flags["dry-run"]) {
      yield new CommandOutput(buildResult(orgSlug, project, true));
      return;
    }

    // Confirmation gate — non-interactive guard is handled by buildDeleteCommand
    if (!isConfirmationBypassed(flags)) {
      const expected = `${orgSlug}/${project.slug}`;
      const confirmed = await confirmByTyping(
        expected,
        `Type '${expected}' to permanently delete project '${project.name}':`,
      );
      if (!confirmed) {
        log.info("Cancelled.");
        return;
      }
    }

    try {
      await deleteProject(orgSlug, project.slug);
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        throw await buildPermissionError(orgSlug, project.slug);
      }
      throw error;
    }

    yield new CommandOutput(buildResult(orgSlug, project));
  },
});
