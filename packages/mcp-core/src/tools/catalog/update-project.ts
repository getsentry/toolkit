import { z } from "zod";
import { ApiClientError } from "../../api-client";
import type { Project } from "../../api-client/index";
import { UserInputError } from "../../errors";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamOrganizationSlug,
  ParamPlatform,
  ParamProjectSlug,
  ParamRegionUrl,
} from "../../schema";
import { logIssue } from "../../telem/logging";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";

export const updateProjectOutputSchema = z.object({
  project: z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    platform: z.string().nullable(),
    subjectPrefix: z.string().optional(),
    subjectTemplate: z.string().optional(),
  }),
});

export default defineTool({
  name: "update_project",
  title: "Update Project",
  access: ["project-management"], // Only available in project-management access
  requiredScopes: ["project:write"],
  description:
    "Rename a Sentry project, change its slug or platform, or update its email notification subject prefix or template. Returns the updated project. To change which teams can access a project, use add_team_to_project or remove_team_from_project.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    projectSlug: ParamProjectSlug,
    name: z
      .string()
      .trim()
      .describe("New display name.")
      .nullable()
      .default(null),
    slug: ParamProjectSlug.describe(
      "New slug, unique in the organization. The project moves to the new slug.",
    )
      .nullable()
      .default(null),
    platform: ParamPlatform.nullable().default(null),
    subjectPrefix: z
      .string()
      .max(200)
      .describe(
        "Prefix for alert email subjects (max 200 characters). Pass an empty string to clear it.",
      )
      .nullable()
      .default(null),
    subjectTemplate: z
      .string()
      .describe("Template for alert email subjects.")
      .nullable()
      .default(null),
  },
  undo: "self",
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  outputSchema: updateProjectOutputSchema,
  async handler(params, context: ServerContext) {
    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    const organizationSlug = params.organizationSlug;

    setTargetTagsAndAttributes(params);

    const hasProjectUpdates =
      params.name ||
      params.slug ||
      params.platform ||
      params.subjectPrefix !== null ||
      params.subjectTemplate !== null;
    if (!hasProjectUpdates) {
      // oxlint-disable-next-line toolkit/no-handler-input-checks -- Sentry's partial PUT accepts {} as a no-op write
      throw new UserInputError(
        "At least one project metadata field is required: `name`, `slug`, `platform`, `subjectPrefix`, or `subjectTemplate`.",
      );
    }

    if (params.slug && context.constraints.projectSlug) {
      // oxlint-disable-next-line toolkit/no-handler-input-checks -- session project constraint, which Sentry can't see
      throw new UserInputError(
        "Project slug changes require an organization-scoped or unconstrained session. Reconnect without a project constraint before renaming the project slug.",
      );
    }

    let project: Project;
    try {
      project = await apiService.updateProject({
        organizationSlug,
        projectSlug: params.projectSlug,
        name: params.name,
        slug: params.slug,
        platform: params.platform,
        subjectPrefix: params.subjectPrefix,
        subjectTemplate: params.subjectTemplate,
      });
    } catch (err) {
      if (err instanceof ApiClientError || apiService.signal?.aborted) {
        throw err;
      }
      logIssue(err);
      throw new Error(
        `Failed to update project ${params.projectSlug}: ${err instanceof Error ? err.message : "Unknown error"}`,
        { cause: err },
      );
    }

    return structuredResult({
      project: {
        id: String(project.id),
        slug: project.slug,
        name: project.name,
        platform: project.platform ?? null,
        ...(project.subjectPrefix !== undefined && {
          subjectPrefix: project.subjectPrefix,
        }),
        ...(project.subjectTemplate !== undefined && {
          subjectTemplate: project.subjectTemplate,
        }),
      },
    });
  },
});
