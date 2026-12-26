import { getClient } from "@sentry/core";
import { z } from "zod";
import { UserInputError } from "../../errors";
import {
  getConstraintKeysToFilter,
  getConstraintParametersToInject,
} from "../../internal/constraint-helpers";
import { withRoutedCredential } from "../../internal/tool-helpers/credential-routing";
import {
  applyDefaultOrganization,
  isOrganizationSlugRequired,
} from "../../internal/tool-helpers/default-organization";
import { isPlainObject } from "../../internal/type-guards";
import { type Access, isEnabledByAccess } from "../../access";
import type { ProjectCapabilities, ServerContext } from "../../types";
import {
  isCatalogInfrastructureToolName,
  isOutsideCatalogToolName,
  isTopLevelTool,
} from "../surfaces";
import {
  type ToolConfig,
  type DescriptionContext,
  isToolInDistribution,
  isToolVisibleInMode,
  resolveDescription,
} from "../types";

export type ToolRegistry = Record<string, ToolConfig>;

export interface ToolWithContext {
  key: string;
  tool: ToolConfig;
  isCatalogTool: boolean;
  isTopLevel: boolean;
}

export interface CatalogContext {
  context: ServerContext;
  experimentalMode: boolean;
  useDefaultSurfacePolicy: boolean;
}

function getToolPlacement({
  key,
  tool,
  experimentalMode,
  useDefaultSurfacePolicy,
}: {
  key: string;
  tool: ToolConfig;
  experimentalMode: boolean;
  useDefaultSurfacePolicy: boolean;
}): {
  isCatalogTool: boolean;
  isTopLevel: boolean;
} {
  if (useDefaultSurfacePolicy) {
    return {
      isCatalogTool: !isOutsideCatalogToolName(key),
      isTopLevel: isTopLevelTool(tool, experimentalMode),
    };
  }

  // Custom registries are direct by default so existing tests and local mocks
  // do not need a central surface assignment.
  return { isCatalogTool: true, isTopLevel: true };
}

function hasRequiredCapabilities({
  tool,
  context,
}: {
  tool: ToolConfig;
  context: ServerContext;
}): boolean {
  if (
    !context.constraints.projectSlug ||
    !context.constraints.projectCapabilities ||
    !tool.requiredCapabilities?.length
  ) {
    return true;
  }

  const caps = context.constraints.projectCapabilities;
  return tool.requiredCapabilities.every(
    (cap: keyof ProjectCapabilities) => caps[cap] === true,
  );
}

function isAllowedByAccess({
  tool,
  context,
}: {
  tool: ToolConfig;
  context: ServerContext;
}): boolean {
  const grantedAccess: Set<Access> | undefined = context.grantedAccess
    ? new Set<Access>(context.grantedAccess)
    : undefined;

  if (!grantedAccess) {
    return false;
  }

  return (
    tool.access.length > 0 && isEnabledByAccess(grantedAccess, tool.access)
  );
}

const INBOX_TOOL_NAMES = new Set(["find_inbox_items"]);

function isHiddenByConstraints({
  key,
  context,
}: {
  key: string;
  context: ServerContext;
}): boolean {
  return (
    (key === "find_organizations" && !!context.constraints.organizationSlug) ||
    (key === "find_projects" && !!context.constraints.projectSlug) ||
    (key === "create_project" && !!context.constraints.projectSlug) ||
    // Sentry's size analysis response doesn't name the build's project, so a
    // project-scoped session cannot keep to its project.
    (key === "get_size_analysis" && !!context.constraints.projectSlug) ||
    // The inbox spans every project and Sentry cannot filter it by one, so a
    // project-scoped session cannot keep to its project.
    (INBOX_TOOL_NAMES.has(key) && !!context.constraints.projectSlug)
  );
}

// submit_feedback_to_sentry_team can only deliver reports when Sentry telemetry has a DSN
// (e.g. stdio without SENTRY_DSN has none), so hide it otherwise.
function isMissingFeedbackDsn(key: string): boolean {
  return key === "submit_feedback_to_sentry_team" && !getClient()?.getDsn();
}

/**
 * The input schema a session exposes: constrained keys are removed, and a
 * required `organizationSlug` becomes optional because
 * {@link applyDefaultOrganization} fills it, or explains which one to pass.
 */
export function getFilteredInputSchema(
  tool: ToolConfig,
  context: ServerContext,
): Record<string, z.ZodType> {
  const constraintKeysToFilter = new Set(
    getConstraintKeysToFilter(context.constraints, tool.inputSchema),
  );

  const schema = Object.fromEntries(
    Object.entries(tool.inputSchema).filter(
      ([key]) => !constraintKeysToFilter.has(key),
    ),
  ) as Record<string, z.ZodType>;
  if (
    "organizationSlug" in schema &&
    isOrganizationSlugRequired(schema["organizationSlug"])
  ) {
    schema["organizationSlug"] = schema["organizationSlug"].optional();
  }
  return schema;
}

export function getToolInputSchema(tool: ToolConfig, context: ServerContext) {
  const schema = z.object(getFilteredInputSchema(tool, context));
  const { validateRawInput } = tool;
  if (!validateRawInput) return schema;

  return z.preprocess((input, ctx) => {
    if (isPlainObject(input)) {
      const message = validateRawInput(input);
      if (message !== undefined) {
        ctx.addIssue({ code: "custom", message });
      }
    }
    return input;
  }, schema);
}

export function injectConstraintParams(
  params: Record<string, unknown>,
  tool: ToolConfig,
  context: ServerContext,
): Record<string, unknown> {
  return {
    ...params,
    ...getConstraintParametersToInject(context.constraints, tool.inputSchema),
  };
}

export function getAvailableTools({
  tools,
  context,
  experimentalMode,
  useDefaultSurfacePolicy,
}: CatalogContext & {
  tools: ToolRegistry;
}): ToolWithContext[] {
  const availableTools: ToolWithContext[] = [];

  for (const [key, tool] of Object.entries(tools)) {
    const placement = getToolPlacement({
      key,
      tool,
      experimentalMode,
      useDefaultSurfacePolicy,
    });

    if (!placement.isCatalogTool && !placement.isTopLevel) {
      continue;
    }

    if (!isToolVisibleInMode(tool, experimentalMode)) {
      continue;
    }

    if (!isToolInDistribution(tool, context.distribution)) {
      continue;
    }

    if (!isAllowedByAccess({ tool, context })) {
      continue;
    }

    if (isHiddenByConstraints({ key, context })) {
      continue;
    }

    if (!hasRequiredCapabilities({ tool, context })) {
      continue;
    }

    if (isMissingFeedbackDsn(key)) {
      continue;
    }

    availableTools.push({ key, tool, ...placement });
  }

  return availableTools;
}

export function getToolsForMcpRegistration({
  tools,
  context,
  experimentalMode,
  useDefaultSurfacePolicy,
}: CatalogContext & {
  tools: ToolRegistry;
}): ToolWithContext[] {
  const availableTools = getAvailableTools({
    tools,
    context,
    experimentalMode,
    useDefaultSurfacePolicy,
  });

  return availableTools.filter(({ isTopLevel }) => isTopLevel);
}

export function getSearchableTools({
  tools,
  context,
  experimentalMode,
  useDefaultSurfacePolicy,
}: CatalogContext & {
  tools: ToolRegistry;
}): ToolWithContext[] {
  return getAvailableTools({
    tools,
    context,
    experimentalMode,
    useDefaultSurfacePolicy,
  }).filter(
    ({ key, isCatalogTool }) =>
      isCatalogTool && !isCatalogInfrastructureToolName(key),
  );
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "arguments";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}

export async function executeToolHandler({
  tool,
  params,
  context,
}: {
  tool: ToolConfig;
  params: Record<string, unknown>;
  context: ServerContext;
}) {
  const paramsWithConstraints = await prepareToolCallParams({
    tool,
    params,
    context,
  });

  return await withRoutedCredential(
    context,
    paramsWithConstraints,
    async (callContext) =>
      await tool.handler(paramsWithConstraints as never, callContext),
  );
}

export function prepareToolParams({
  tool,
  params,
  context,
}: {
  tool: ToolConfig;
  params: Record<string, unknown>;
  context: ServerContext;
}): Record<string, unknown> {
  const parsed = getToolInputSchema(tool, context).safeParse(params);

  if (!parsed.success) {
    throw new UserInputError(
      `Invalid arguments for ${tool.name}: ${formatZodIssues(parsed.error)}`,
    );
  }

  return injectConstraintParams(parsed.data, tool, context);
}

/**
 * {@link prepareToolParams}, then {@link applyDefaultOrganization}. Every
 * tool call runs through this before its credential is routed, so routing
 * sees the defaulted organization.
 */
export async function prepareToolCallParams({
  tool,
  params,
  context,
}: {
  tool: ToolConfig;
  params: Record<string, unknown>;
  context: ServerContext;
}): Promise<Record<string, unknown>> {
  return await applyDefaultOrganization({
    tool,
    params: prepareToolParams({ tool, params, context }),
    rawParams: params,
    context,
  });
}

export function resolveToolDescription(
  tool: ToolConfig,
  context: DescriptionContext,
): string {
  return resolveDescription(tool.description, context);
}
