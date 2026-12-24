/**
 * Access: User-facing authorization system for MCP server capabilities
 *
 * Access bundle related tools into functional capabilities that users can enable.
 * They coexist with traditional Sentry API scopes during the transition period.
 */

// Access type
export type Access =
  | "inspect"
  | "triage"
  | "project-management"
  | "seer"
  | "docs"
  | "snapshots";

// Central registry with metadata (used by OAuth UI)
export interface AccessDefinition {
  id: Access;
  name: string;
  description: string;
  defaultEnabled: boolean;
  deprecated?: boolean;
  order: number;
  toolCount?: number; // Number of tools enabled by this access (calculated dynamically)
}

export const ACCESS: Record<Access, AccessDefinition> = {
  inspect: {
    id: "inspect",
    name: "Inspect Issues & Events",
    description:
      "Read-only access to core Sentry data: issues, events, traces, replays, releases, saved Explore queries, cron monitors, uptime monitors, metric monitors, profiles, documentation, and project metadata",
    defaultEnabled: true,
    order: 1,
  },
  seer: {
    id: "seer",
    name: "Seer",
    description:
      "Sentry's AI debugger that helps you analyze, root cause, and fix issues",
    defaultEnabled: true,
    order: 2,
  },
  docs: {
    id: "docs",
    name: "Documentation",
    description:
      "Deprecated legacy docs-only grant. Documentation tools are now available through Inspect Issues & Events.",
    defaultEnabled: false,
    deprecated: true,
    order: 3,
  },
  triage: {
    id: "triage",
    name: "Triage Issues",
    description: "Resolve, assign, and update issues",
    defaultEnabled: false,
    order: 4,
  },
  "project-management": {
    id: "project-management",
    name: "Manage Projects & Teams",
    description:
      "Create and modify projects, teams, DSNs, saved Explore queries, cron monitors and their environments, uptime monitors, metric monitors, alert rules, and dashboards",
    defaultEnabled: false,
    order: 5,
  },
  snapshots: {
    id: "snapshots",
    name: "Approve Snapshots",
    description: "Approve snapshot changes so their status check passes",
    defaultEnabled: false,
    order: 6,
  },
};

// Sorted array for UI ordering
export const ACCESS_ARRAY: AccessDefinition[] = Object.values(ACCESS).sort(
  (a, b) => a.order - b.order,
);

// Get access with tool counts (used by build script only)
export async function getAccessArrayWithCounts(): Promise<AccessDefinition[]> {
  // Dynamically import to avoid circular dependency
  const toolsModule = await import("./tools");
  const surfacesModule = await import("./tools/surfaces");
  const tools = toolsModule.default;
  const isCatalogInfrastructureTool =
    surfacesModule.isCatalogInfrastructureToolName;
  const isWrapperTool = surfacesModule.isWrapperToolName;

  const counts = new Map<Access, number>();

  // Initialize counts
  for (const access of Object.keys(ACCESS)) {
    counts.set(access as Access, 0);
  }

  // Count tools for each access
  for (const [toolName, tool] of Object.entries(tools)) {
    if (isWrapperTool(toolName) || isCatalogInfrastructureTool(toolName)) {
      continue;
    }
    if (tool.includeInAccessDefinitions === false) {
      continue;
    }
    if (Array.isArray(tool.access)) {
      for (const access of tool.access) {
        counts.set(access, (counts.get(access) || 0) + 1);
      }
    }
  }

  return ACCESS_ARRAY.map((access) => ({
    ...access,
    toolCount: counts.get(access.id) || 0,
  }));
}

// All access (for foundational tools that should be available to all access)
export const ALL_ACCESS: Access[] = Object.keys(ACCESS) as Access[];

// Active access (for default grants that should exclude deprecated legacy access)
export const ACTIVE_ACCESS: Access[] = ACCESS_ARRAY.filter(
  (s) => !s.deprecated,
).map((s) => s.id);

// Default access
export const DEFAULT_ACCESS: Access[] = ACCESS_ARRAY.filter(
  (s) => s.defaultEnabled,
).map((s) => s.id);

// Validation
export function isValidAccess(access: string): access is Access {
  return Object.hasOwn(ACCESS, access);
}

// Check if tool is enabled by granted access (ANY match = enabled)
export function isEnabledByAccess(
  grantedAccess: Set<Access> | undefined,
  toolAccess: Access[],
): boolean {
  if (!grantedAccess || toolAccess.length === 0) return false;
  return toolAccess.some((access) => grantedAccess.has(access));
}

/** Tools a disabled access leaves enabled, and the granted access keeping them. */
export interface RetainedAccessTools {
  tools: string[];
  grantedBy: Access[];
}

/**
 * Report a disabled access that removes none of its tools.
 *
 * A tool stays enabled while any granted access lists it, so disabling an access
 * whose tools all belong to another granted access changes nothing. Returns
 * the tools that stay enabled, or `undefined` when disabling the access
 * removes at least one tool. Foundational tools, which list every access, are
 * ignored because no access grant can remove them.
 */
export function findRetainedAccessTools(
  tools: Record<string, { access: readonly Access[] }>,
  grantedAccess: ReadonlySet<Access>,
  disabledAccess: Access,
): RetainedAccessTools | undefined {
  const retained: string[] = [];
  const grantedBy = new Set<Access>();
  for (const [name, tool] of Object.entries(tools)) {
    if (
      !tool.access.includes(disabledAccess) ||
      ALL_ACCESS.every((access) => tool.access.includes(access))
    ) {
      continue;
    }
    const keeping = tool.access.filter(
      (access) => access !== disabledAccess && grantedAccess.has(access),
    );
    if (keeping.length === 0) {
      return undefined;
    }
    retained.push(name);
    for (const access of keeping) {
      grantedBy.add(access);
    }
  }
  if (retained.length === 0) {
    return undefined;
  }
  return {
    tools: retained.sort(),
    grantedBy: ALL_ACCESS.filter((access) => grantedBy.has(access)),
  };
}

// Parse and validate access from input
export function parseAccess(input: unknown): {
  valid: Set<Access>;
  invalid: string[];
} {
  const valid = new Set<Access>();
  const invalid: string[] = [];

  if (!input) return { valid, invalid };

  // Parse access from string (comma-separated) or array (from JSON)
  let entries: string[] = [];
  if (typeof input === "string") {
    entries = input.split(",");
  } else if (Array.isArray(input)) {
    entries = input.map((v) => (typeof v === "string" ? v : ""));
  }

  for (const entry of entries) {
    const trimmed = String(entry).trim();
    if (isValidAccess(trimmed)) {
      valid.add(trimmed);
    } else if (trimmed) {
      invalid.push(trimmed);
    }
  }

  return { valid, invalid };
}

// Calculate required scopes from granted access
export async function getScopesForAccess(
  grantedAccess: Set<Access>,
): Promise<Set<string>> {
  // Import here to avoid circular dependency at module load time
  const { DEFAULT_SCOPES } = await import("./constants.js");
  const toolsModule = await import("./tools/index.js");
  const surfacesModule = await import("./tools/surfaces.js");
  const tools = toolsModule.default;
  const isCatalogInfrastructureTool =
    surfacesModule.isCatalogInfrastructureToolName;
  const isWrapperTool = surfacesModule.isWrapperToolName;

  const scopes = new Set<string>(DEFAULT_SCOPES);

  // Iterate through all tools and collect required scopes for tools enabled by granted access
  for (const [toolName, tool] of Object.entries(tools)) {
    if (isWrapperTool(toolName) || isCatalogInfrastructureTool(toolName)) {
      continue;
    }
    // Check if any of the tool's access is granted
    const toolEnabled = tool.access.some((access) => grantedAccess.has(access));

    // If tool is enabled by granted access, add its required scopes
    if (toolEnabled) {
      for (const scope of tool.requiredScopes) {
        scopes.add(scope);
      }
    }
  }

  return scopes;
}
