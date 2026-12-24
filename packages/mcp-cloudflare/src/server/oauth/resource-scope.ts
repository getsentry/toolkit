/**
 * Parse RFC 8707 `resource` URLs that scope this MCP deployment to an org/project.
 * Example: https://example.com/mcp/my-org/backend
 */
export function parseResourceMcpConstraints(
  resource: string | null | undefined,
): { organizationSlug: string; projectSlug: string | null } | null {
  if (!resource) {
    return null;
  }

  try {
    const { pathname } = new URL(resource);
    const [root, organizationSlug, projectSlug, ...extraSegments] = pathname
      .split("/")
      .filter(Boolean);

    // Accept only /mcp/:org and /mcp/:org/:project.
    if (
      root !== "mcp" ||
      organizationSlug === undefined ||
      extraSegments.length > 0
    ) {
      return null;
    }

    return { organizationSlug, projectSlug: projectSlug ?? null };
  } catch {
    return null;
  }
}

export type GrantScope = {
  organizationSlug?: string | null | undefined;
  projectSlug?: string | null | undefined;
};

/**
 * Whether an org/project scope falls outside what a grant authorized. An
 * organization-scoped grant covers that organization and its projects; a
 * project-scoped grant covers only that project. Returns which constraint is
 * violated, or null when the scope is within the grant.
 */
export function getGrantScopeViolation(
  grant: GrantScope,
  requested: GrantScope,
): "organization" | "project" | null {
  const grantOrganization = grant.organizationSlug?.trim() || null;
  const grantProject = grant.projectSlug?.trim() || null;
  if (grantOrganization && requested.organizationSlug !== grantOrganization) {
    return "organization";
  }
  if (grantProject && requested.projectSlug !== grantProject) {
    return "project";
  }
  return null;
}
