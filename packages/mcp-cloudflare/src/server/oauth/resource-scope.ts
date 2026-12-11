import { EXPERIMENTAL_SCOPES, SCOPES } from "../../constants";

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

/**
 * Sentry scopes to request for a connection to `resource`.
 *
 * A `?experimental=1` resource also gets {@link EXPERIMENTAL_SCOPES}, unless
 * it names a project: project-scoped sessions hide the tools that use them.
 */
export function getUpstreamScopes(
  resource: string | null | undefined,
): string[] {
  const scopes = Object.keys(SCOPES);
  if (!resource) {
    return scopes;
  }
  let experimental: boolean;
  try {
    experimental = new URL(resource).searchParams.get("experimental") === "1";
  } catch {
    return scopes;
  }
  if (!experimental || parseResourceMcpConstraints(resource)?.projectSlug) {
    return scopes;
  }
  return [...scopes, ...Object.keys(EXPERIMENTAL_SCOPES)];
}
