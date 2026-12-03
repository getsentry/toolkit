import { z } from "zod";
import { ApiValidationError } from "../../api-client/index";
import { UserInputError } from "../../errors";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import { ParamOrganizationSlug, ParamRegionUrl } from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";

export const approveSnapshotOutputSchema = z.object({
  organizationSlug: z.string(),
  snapshotId: z.string(),
  url: z.string(),
  result: z.enum(["approved", "already_approved"]),
});

export default defineTool({
  name: "approve_snapshot",
  title: "Approve Snapshot",
  skills: ["snapshots"],
  requiredScopes: ["project:releases"],
  description:
    "Approve a preprod snapshot's visual changes so its status check passes. Only call this when the user asks to approve a snapshot. Use get_snapshot first to check that approval.status is requires_approval.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    snapshotId: z
      .string()
      .trim()
      .min(1)
      .describe("Numeric snapshot artifact ID."),
    regionUrl: ParamRegionUrl.nullable().default(null),
  },
  outputSchema: approveSnapshotOutputSchema,
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  async handler(params, context: ServerContext) {
    setTargetTagsAndAttributes(params);

    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });

    let detail: string;
    try {
      detail = await apiService.approveSnapshot({
        organizationSlug: params.organizationSlug,
        snapshotId: params.snapshotId,
      });
    } catch (error) {
      if (
        error instanceof ApiValidationError &&
        error.status === 400 &&
        error.detail
      ) {
        throw new UserInputError(error.detail);
      }
      throw error;
    }

    return structuredResult({
      organizationSlug: params.organizationSlug,
      snapshotId: params.snapshotId,
      url: apiService.getPreprodSnapshotUrl(
        params.organizationSlug,
        params.snapshotId,
      ),
      result:
        detail === "Already approved"
          ? ("already_approved" as const)
          : ("approved" as const),
    });
  },
});
