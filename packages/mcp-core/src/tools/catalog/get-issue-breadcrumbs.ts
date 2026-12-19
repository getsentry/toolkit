import { z } from "zod";
import { ApiNotFoundError } from "../../api-client";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import {
  fetchIssueBreadcrumbs,
  issueBreadcrumbsOutputSchema,
} from "../../internal/tool-helpers/breadcrumbs";
import { defineTool } from "../../internal/tool-helpers/define";
import { enhanceNotFoundError } from "../../internal/tool-helpers/enhance-error";
import {
  ensureIssueWithinProjectConstraint,
  parseIssueParams,
} from "../../internal/tool-helpers/issue";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamEventIdOrLatest,
  ParamIssueShortId,
  ParamIssueUrl,
  ParamOrganizationSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";

export default defineTool({
  name: "get_issue_breadcrumbs",
  title: "Get Issue Breadcrumbs",
  skills: ["inspect", "triage"],
  requiredScopes: ["event:read"],
  description:
    "Get the breadcrumb trail of a Sentry issue event: the navigation, console, HTTP, and user actions leading up to the error. Pass breadcrumbIndex to return a single breadcrumb with its full untruncated message and pretty-printed data.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug.optional(),
    regionUrl: ParamRegionUrl.nullable().default(null),
    issueId: ParamIssueShortId.optional(),
    issueUrl: ParamIssueUrl.optional(),
    eventId: ParamEventIdOrLatest,
    breadcrumbIndex: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "Zero-based index into the event's breadcrumbs array to return only that single breadcrumb with its full untruncated message and pretty-printed data.",
      ),
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  outputSchema: issueBreadcrumbsOutputSchema,
  async handler(params, context: ServerContext) {
    const parsed = parseIssueParams({
      issueUrl: params.issueUrl,
      issueId: params.issueId,
      organizationSlug:
        params.organizationSlug ?? context.constraints.organizationSlug,
    });
    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? context.constraints.regionUrl ?? undefined,
    });

    setTargetTagsAndAttributes({
      organizationSlug: parsed.organizationSlug,
      issueId: parsed.issueId,
    });

    try {
      await ensureIssueWithinProjectConstraint({
        apiService,
        organizationSlug: parsed.organizationSlug,
        issueId: parsed.issueId,
        projectSlug: context.constraints.projectSlug,
      });
      return structuredResult(
        await fetchIssueBreadcrumbs(
          apiService,
          parsed.organizationSlug,
          parsed.issueId,
          params.eventId,
          params.breadcrumbIndex,
        ),
      );
    } catch (error) {
      if (error instanceof ApiNotFoundError) {
        throw enhanceNotFoundError(error, {
          organizationSlug: parsed.organizationSlug,
          issueId: parsed.issueId,
          eventId: params.eventId,
        });
      }
      throw error;
    }
  },
});
