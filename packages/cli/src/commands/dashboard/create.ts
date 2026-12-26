/**
 * sentry dashboard create
 *
 * Create a new dashboard in a Sentry organization.
 */

import type { SentryContext } from "../../context.js";
import { createDashboard, getProject } from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import {
  type ParsedOrgProject,
  parseOrgProjectInput,
} from "../../lib/arg-parsing.js";
import { buildCommand } from "../../lib/command.js";
import { ORG_PROJECT_TARGET } from "../../lib/completion-target.js";
import { ContextError, ValidationError } from "../../lib/errors.js";
import { formatDashboardCreated } from "../../lib/formatters/human.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { logger } from "../../lib/logger.js";
import {
  type BoundArguments,
  boundArguments,
} from "../../lib/positional-parse.js";
import {
  fetchProjectId,
  resolveAllTargets,
  resolveOrg,
  resolveProjectBoundSlug,
  toNumericId,
} from "../../lib/resolve-target.js";
import { applySentryUrlContext } from "../../lib/sentry-url-parser.js";
import { buildDashboardUrl } from "../../lib/sentry-web-urls.js";
import { setOrgProjectContext } from "../../lib/telemetry.js";
import { DashboardCreateOutputSchema } from "../../generated/output-schemas/dashboard.js";
import { withDashboardErrors } from "./resolve.js";

const log = logger.withTag("dashboard.create");

type CreateFlags = {
  readonly json: boolean;
  readonly fields?: string[];
};

/** `dashboard create`'s positionals, parsed: the title and the target. */
type CreateInput = {
  readonly title: string;
  readonly target: ParsedOrgProject;
  /** Server of a pasted Sentry URL, for `applySentryUrlContext` */
  readonly baseUrl?: string | undefined;
};

/**
 * Parse `dashboard create`'s positionals without side effects.
 *
 * Handles:
 * - `<title>` — title only (auto-detect org/project)
 * - `<target> <title...>` — explicit target + title; the title's words may
 *   be separate arguments
 *
 * @throws {ValidationError} When there is no title or the target is invalid
 */
function parseCreateInput(args: readonly string[]): CreateInput {
  const [first, ...rest] = args;
  if (first === undefined) {
    throw new ValidationError("Dashboard title is required.", "title");
  }
  if (rest.length === 0) {
    const title = first.trim();
    if (title.length === 0) {
      throw new ValidationError("Dashboard title is required.", "title");
    }
    return { title, target: { type: "auto-detect" } };
  }
  const title = rest.join(" ").trim();
  if (title.length === 0) {
    throw new ValidationError("Dashboard title is required.", "title");
  }
  const { parsed, baseUrl } = parseOrgProjectInput(first);
  return { title, target: parsed, baseUrl };
}

/** Result of resolving org + project IDs from the parsed target */
type ResolvedDashboardTarget = {
  orgSlug: string;
  projectIds: number[];
};

/** `dashboard create`'s `[<org/project>] <title>` arguments. */
export type DashboardCreateArguments = BoundArguments<
  CreateInput,
  ResolvedDashboardTarget
>;

/** Enrich targets that lack a projectId by calling the project API */
async function enrichTargetProjectIds(
  targets: { org: string; project: string; projectId?: number | undefined }[],
): Promise<number[]> {
  const enriched = await Promise.all(
    targets.map(async (t) => {
      if (t.projectId !== undefined) {
        return t.projectId;
      }
      try {
        const info = await getProject(t.org, t.project);
        return toNumericId(info.id);
      } catch (error) {
        log.debug("Failed to look up project ID for dashboard target", {
          org: t.org,
          project: t.project,
          error,
        });
        return;
      }
    }),
  );
  return enriched.filter((id): id is number => id !== undefined);
}

/** Resolve org and project IDs from the parsed target argument */
async function resolveDashboardTarget(
  parsed: ParsedOrgProject,
  cwd: string,
): Promise<ResolvedDashboardTarget> {
  switch (parsed.type) {
    case "explicit": {
      setOrgProjectContext([parsed.org], [parsed.project]);
      const pid = await fetchProjectId(parsed.org, parsed.project);
      return {
        orgSlug: parsed.org,
        projectIds: pid !== undefined ? [pid] : [],
      };
    }
    case "org-all":
      setOrgProjectContext([parsed.org], []);
      return { orgSlug: parsed.org, projectIds: [] };

    case "project-search": {
      const found = await resolveProjectBoundSlug(
        parsed.projectSlug,
        sentry`dashboard create <org>/<project> <title>`,
        undefined,
        parsed.originalSlug,
      );
      const pid = toNumericId(found.projectData.id);
      return {
        orgSlug: found.org,
        projectIds: pid !== undefined ? [pid] : [],
      };
    }
    case "auto-detect": {
      const result = await resolveAllTargets({ cwd });
      if (result.targets.length === 0) {
        const resolved = await resolveOrg({ cwd });
        if (!resolved) {
          throw new ContextError(
            "Organization",
            sentry`dashboard create <org>/ <title>`,
          );
        }
        return { orgSlug: resolved.org, projectIds: [] };
      }
      const orgSlug = (result.targets[0] as (typeof result.targets)[0]).org;
      const projectIds = await enrichTargetProjectIds(result.targets);
      return { orgSlug, projectIds };
    }
    default: {
      const _exhaustive: never = parsed;
      throw new Error(
        `Unexpected parsed type: ${(_exhaustive as { type: string }).type}`,
      );
    }
  }
}

export const createCommand = buildCommand({
  docs: {
    brief: "Create a dashboard",
    fullDescription:
      "Create a new Sentry dashboard.\n\n" +
      "Add widgets after creation with `sentry dashboard widget add`.",
    examples: [
      {
        description: "Create a dashboard (organization auto-detected)",
        run: "dashboard create 'Frontend Performance'",
      },
      {
        description: "Create a dashboard in an explicit organization",
        run: "dashboard create my-org/ 'My Dashboard'",
      },
      {
        description: "Use the organization of an explicit project",
        run: "dashboard create my-org/my-project 'My Dashboard'",
      },
    ],
  },
  output: {
    human: formatDashboardCreated,
    schema: DashboardCreateOutputSchema,
  },
  parameters: {
    positional: boundArguments({
      args: [{ name: "org/project", optional: true }, { name: "title" }],
      brief: "[<org/project>] <title>",
      kind: ORG_PROJECT_TARGET,
      parse: parseCreateInput,
      resolve: async (input: CreateInput, context: SentryContext) => {
        if (input.baseUrl) {
          applySentryUrlContext(input.baseUrl);
        }
        return await resolveDashboardTarget(input.target, context.cwd);
      },
    }),
    flags: {},
  },
  async *func(
    this: SentryContext,
    _flags: CreateFlags,
    args: DashboardCreateArguments,
  ) {
    const { title } = args.parsed;
    const { orgSlug, projectIds } = await args.resolved;

    const dashboard = await withDashboardErrors(
      { orgSlug, operation: "create" },
      () =>
        createDashboard(orgSlug, {
          title,
          widgets: [],
          projects: projectIds.length > 0 ? projectIds : undefined,
        }),
    );
    const url = buildDashboardUrl(orgSlug, dashboard.id);

    yield new CommandOutput({ ...dashboard, url });
    return { hint: `Dashboard: ${url}` };
  },
});
