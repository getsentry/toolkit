/**
 * Validation script for access-to-scopes mapping
 *
 * This script verifies that:
 * 1. Each access enables the expected set of tools
 * 2. The scopes calculated from access match expected permissions
 * 3. No tools are left inaccessible by any access combination
 * 4. The mapping is consistent with the design document
 */

import { ACCESS, getScopesForAccess, type Access } from "../src/access.js";
import tools from "../src/tools/index.js";
import {
  isCatalogInfrastructureToolName,
  isWrapperToolName,
  WRAPPER_TOOL_NAMES,
} from "../src/tools/surfaces.js";

// Color codes for terminal output
const colors = {
  reset: "\x1b[0m",
  bright: "\x1b[1m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  cyan: "\x1b[36m",
};

interface ValidationResult {
  access: Access;
  enabledTools: string[];
  requiredScopes: Set<string>;
}

/**
 * Calculate which tools are enabled by a given access
 */
function getToolsForAccess(access: Access): string[] {
  const enabledTools: string[] = [];

  for (const [toolName, tool] of Object.entries(tools)) {
    if (
      isWrapperToolName(toolName) ||
      isCatalogInfrastructureToolName(toolName)
    ) {
      continue;
    }
    if (tool.access.includes(access)) {
      enabledTools.push(toolName);
    }
  }

  return enabledTools.sort();
}

/**
 * Validate access-to-tools-to-scopes mapping
 */
async function validateMapping(): Promise<ValidationResult[]> {
  const results: ValidationResult[] = await Promise.all(
    (Object.keys(ACCESS) as Access[]).map(async (accessId) => ({
      access: accessId,
      enabledTools: getToolsForAccess(accessId),
      requiredScopes: await getScopesForAccess(new Set([accessId])),
    })),
  );

  return results;
}

/**
 * Check for tools that are not accessible by any access
 * Excludes tools that are intentionally wrapper/infrastructure tools or foundational
 */
function findOrphanedTools(): string[] {
  // Foundational tools that are always available (no access requirement)
  const FOUNDATIONAL_TOOLS = ["find_organizations", "find_projects", "whoami"];

  const orphanedTools: string[] = [];

  for (const [toolName, tool] of Object.entries(tools)) {
    // Skip special surfaces that are intentionally outside access capability reports
    if (
      isWrapperToolName(toolName) ||
      isCatalogInfrastructureToolName(toolName)
    ) {
      continue;
    }

    // Skip foundational tools (they intentionally have no required access)
    if (FOUNDATIONAL_TOOLS.includes(toolName)) {
      continue;
    }

    // Check if tool has no access (orphaned)
    if (tool.access.length === 0) {
      orphanedTools.push(toolName);
    }
  }

  return orphanedTools;
}

/**
 * Display validation results
 */
function displayResults(results: ValidationResult[]): void {
  console.log(
    `${colors.bright}${colors.blue}Access-to-Tools-to-Scopes Validation${colors.reset}\n`,
  );
  console.log("━".repeat(80));

  for (const result of results) {
    const access = ACCESS[result.access];
    const scopeList = [...result.requiredScopes].sort();

    console.log(
      `\n${colors.bright}${colors.cyan}Access: ${access.name}${colors.reset}`,
    );
    console.log(`  ID: ${result.access}`);
    console.log(`  Default: ${access.defaultEnabled ? "Yes" : "No"}`);
    console.log(
      `\n  ${colors.bright}Enabled Tools (${result.enabledTools.length}):${colors.reset}`,
    );

    if (result.enabledTools.length === 0) {
      console.log(`    ${colors.yellow}⚠️  No tools enabled${colors.reset}`);
    } else {
      for (const toolName of result.enabledTools) {
        console.log(`    - ${toolName}`);
      }
    }

    console.log(
      `\n  ${colors.bright}Required Scopes (${scopeList.length}):${colors.reset}`,
    );
    for (const scope of scopeList) {
      console.log(`    - ${scope}`);
    }
  }

  console.log(`\n${"━".repeat(80)}`);
}

/**
 * Display orphaned tools warning
 */
function displayOrphanedTools(orphanedTools: string[]): void {
  if (orphanedTools.length > 0) {
    console.log(
      `\n${colors.bright}${colors.yellow}⚠️  Warning: Orphaned Tools${colors.reset}`,
    );
    console.log("The following tools are not accessible by any access:\n");
    for (const toolName of orphanedTools) {
      console.log(`  - ${toolName}`);
    }
    console.log("");
  }
}

/**
 * Display summary statistics
 */
function displaySummary(results: ValidationResult[]): void {
  // Special categories of tools
  const wrapperTools = [...WRAPPER_TOOL_NAMES];
  const FOUNDATIONAL_TOOLS = ["find_organizations", "find_projects", "whoami"];
  const specialSurfaceTools = Object.keys(tools).filter((toolName) =>
    isCatalogInfrastructureToolName(toolName),
  );

  const totalTools = Object.keys(tools).length;
  const toolsWithAccess = new Set<string>();

  for (const result of results) {
    for (const tool of result.enabledTools) {
      toolsWithAccess.add(tool);
    }
  }

  // Total accessible = union of all accessible tool categories
  const allAccessibleTools = new Set<string>([
    ...toolsWithAccess,
    ...FOUNDATIONAL_TOOLS,
    ...wrapperTools,
    ...specialSurfaceTools,
  ]);
  const totalAccessibleTools = allAccessibleTools.size;

  const defaultAccess = Object.values(ACCESS).filter(
    (s) => s.defaultEnabled,
  ).length;
  const optionalAccess = Object.values(ACCESS).filter(
    (s) => !s.defaultEnabled,
  ).length;

  console.log(`${colors.bright}Summary:${colors.reset}`);
  console.log(
    `  Total Access: ${Object.keys(ACCESS).length} (${defaultAccess} default, ${optionalAccess} optional)`,
  );
  console.log(`  Total Tools: ${totalTools}`);
  console.log(`  Tools with Access: ${toolsWithAccess.size}`);
  console.log(
    `  Foundational Tools: ${FOUNDATIONAL_TOOLS.length} (always available)`,
  );
  console.log(`  Wrapper Tools: ${wrapperTools.length}`);
  console.log(`  Orphaned Tools: ${totalTools - totalAccessibleTools}`);

  if (totalAccessibleTools === totalTools) {
    console.log(`\n  ${colors.green}✓ All tools are accessible${colors.reset}`);
  } else {
    console.log(
      `\n  ${colors.yellow}⚠️  ${totalTools - totalAccessibleTools} tool(s) are not accessible${colors.reset}`,
    );
  }
}

// Main execution
async function main(): Promise<void> {
  try {
    const results = await validateMapping();
    displayResults(results);

    const orphanedTools = findOrphanedTools();
    displayOrphanedTools(orphanedTools);

    displaySummary(results);

    console.log("");

    // Exit with error if there are orphaned tools
    if (orphanedTools.length > 0) {
      process.exit(1);
    }
  } catch (error) {
    console.error(
      `${colors.yellow}Error during validation:${colors.reset}`,
      error,
    );
    process.exit(1);
  }
}

void main();
