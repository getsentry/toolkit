/**
 * DSN Error Messages
 *
 * User-friendly error messages for DSN detection failures.
 * Provides helpful context and suggestions for resolving issues.
 */

import { sentry } from "../app-identity.js";
import { getDsnSourceDescription } from "./detector.js";
import { SENTRY_DSN_ENV } from "./env.js";
import { getAccessibleProjects } from "./resolver.js";
import type { DsnDetectionResult } from "./types.js";

/**
 * Format error message when multiple conflicting DSNs are detected
 *
 * Shows all detected DSNs and suggests how to resolve the conflict.
 *
 * @param result - Detection result with conflict
 * @returns Formatted error message
 */
export function formatConflictError(result: DsnDetectionResult): string {
  const lines = ["Error: Multiple Sentry DSNs detected in this project.\n"];

  for (const [i, dsn] of result.all.entries()) {
    lines.push(`  DSN ${i + 1}: ${dsn.raw}`);
    lines.push(`         Source: ${getDsnSourceDescription(dsn)}`);
    if (dsn.projectId) {
      lines.push(`         Project ID: ${dsn.projectId}`);
    }
    lines.push("");
  }

  lines.push("To resolve, specify which project to use:");
  lines.push(`  ${sentry`<command> <org>/<project>`}`);
  lines.push("");
  lines.push("Or set a default project:");
  lines.push(`  ${sentry`cli defaults org <org>`}`);
  lines.push(`  ${sentry`cli defaults project <project>`}`);

  return lines.join("\n");
}

/**
 * Format error message when no DSN is found
 *
 * Shows what was searched and suggests how to configure.
 * Optionally fetches and shows accessible projects from API.
 *
 * @param cwd - Directory that was searched
 * @param showProjects - Whether to fetch and show accessible projects
 * @returns Formatted error message
 */
export async function formatNoDsnError(
  cwd: string,
  showProjects = true,
): Promise<string> {
  const lines = [
    `No Sentry DSN detected in ${cwd}\n`,
    "Searched:",
    `  - ${SENTRY_DSN_ENV} environment variable`,
    "  - .env files (.env, .env.local, .env.development, etc.)",
    "  - JavaScript/TypeScript source code (Sentry.init patterns)",
    "",
  ];

  // Try to fetch and show accessible projects
  if (showProjects) {
    // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
    try {
      const projects = await getAccessibleProjects();

      if (projects.length > 0) {
        lines.push("Your accessible projects:");
        for (const p of projects) {
          lines.push(`  - ${p.org}/${p.project}`);
        }
        lines.push("");
      }
    } catch {
      // Not authenticated or API error - skip project list
    }
  }

  lines.push("To use this command, either:");
  lines.push("");
  lines.push("1. Add SENTRY_DSN to your environment:");
  lines.push(
    "   export SENTRY_DSN=https://<key>@o<org-id>.ingest.sentry.io/<project-id>",
  );
  lines.push("");
  lines.push("2. Add SENTRY_DSN to a .env file:");
  lines.push(
    "   echo 'SENTRY_DSN=https://<key>@o<org-id>.ingest.sentry.io/<project-id>' >> .env",
  );
  lines.push("");
  lines.push("3. Specify project explicitly:");
  lines.push(`   ${sentry`<command> <org>/<project>`}`);
  lines.push("");
  lines.push("4. Set default project:");
  lines.push(`   ${sentry`cli defaults org <org>`}`);
  lines.push(`   ${sentry`cli defaults project <project>`}`);

  return lines.join("\n");
}

/**
 * Format error message for resolution failures
 *
 * @param error - Error that occurred during resolution
 * @param dsn - DSN that failed to resolve
 * @returns Formatted error message
 */
export function formatResolutionError(error: Error, dsnRaw: string): string {
  const lines = [
    "Error: Could not resolve project from DSN.\n",
    `DSN: ${dsnRaw}`,
    `Error: ${error.message}`,
    "",
    "This may happen if:",
    "  - You don't have access to this project",
    "  - The DSN is for a self-hosted Sentry instance",
    "  - The DSN is invalid or expired",
    "",
    "Try specifying the project explicitly:",
    `  ${sentry`<command> <org>/<project>`}`,
  ];

  return lines.join("\n");
}

/**
 * Project info needed for footer formatting.
 * Avoids circular dependency with resolve-target.ts.
 */
type ProjectInfo = {
  /** Organization slug; projects that share one share an org label */
  org: string;
  orgDisplay: string;
  projectDisplay: string;
  detectedFrom?: string | undefined;
};

/**
 * Format a footer message when multiple Sentry projects were detected.
 * Used by commands to inform users about monorepo context.
 *
 * Targets of one org can carry different labels: one resolved from a cache
 * row with the org's name, another from a lookup that only had the slug
 * (`getProject` collapses the org, and the org list cache may have expired).
 * Each org therefore shows the first label that differs from its slug, and
 * the slug only when no project has a name for it.
 *
 * @param projects - Array of resolved project info
 * @returns Formatted footer message
 *
 * @example
 * ```
 * Found 2 Sentry projects:
 *   • my-org / frontend (from packages/frontend/.env)
 *   • my-org / backend (from src/sentry.ts)
 * Use <org>/<project> to target a specific project.
 * ```
 */
export function formatMultipleProjectsFooter(
  projects: readonly ProjectInfo[],
): string {
  if (projects.length <= 1) {
    return "";
  }

  const orgLabels = new Map<string, string>();
  for (const p of projects) {
    if (p.orgDisplay !== p.org && !orgLabels.has(p.org)) {
      orgLabels.set(p.org, p.orgDisplay);
    }
  }

  const lines = [`Found ${projects.length} Sentry projects:`];

  for (const p of projects) {
    const source = p.detectedFrom ? ` (from ${p.detectedFrom})` : "";
    const orgLabel = orgLabels.get(p.org) ?? p.orgDisplay;
    lines.push(`  • ${orgLabel} / ${p.projectDisplay}${source}`);
  }

  lines.push("Use <org>/<project> to target a specific project.");

  return lines.join("\n");
}
