/**
 * Output schemas of the `sentry project` commands.
 */

import { vOrganizationProjectResponseDict } from "@sentry/api/valibot";
import {
  array,
  boolean,
  description,
  type InferOutput,
  literal,
  looseObject,
  nullable,
  object,
  optional,
  pipe,
  string,
} from "valibot";
import { orgListItemSchema } from "./org-list.js";
import { DryRunOutputField } from "./output.js";

const sdkProject = vOrganizationProjectResponseDict.item.entries;

/**
 * `--fields` / SKILL.md documentation schema for a project.
 *
 * Curates the user-facing fields of the auto-generated list-projects item,
 * like {@link SentryOrganizationSchema}; not used for runtime validation.
 */
export const SentryProjectSchema = looseObject({
  id: pipe(string(), description("Project ID")),
  slug: pipe(string(), description("Project slug")),
  name: pipe(string(), description("Project name")),
  platform: optional(sdkProject.platform),
  platforms: optional(sdkProject.platforms),
  dateCreated: optional(sdkProject.dateCreated),
  firstEvent: optional(sdkProject.firstEvent),
  status: optional(pipe(string(), description("Project status"))),
  isBookmarked: optional(sdkProject.isBookmarked),
  isMember: optional(sdkProject.isMember),
  hasAccess: optional(sdkProject.hasAccess),
  features: optional(sdkProject.features),
  team: optional(sdkProject.team),
  teams: optional(sdkProject.teams),
  environments: optional(sdkProject.environments),
  latestRelease: optional(sdkProject.latestRelease),
  organization: optional(
    pipe(
      looseObject({
        id: pipe(string(), description("Organization ID")),
        slug: pipe(string(), description("Organization slug")),
        name: optional(pipe(string(), description("Organization name"))),
      }),
      description("Organization (detail responses only)"),
    ),
  ),
});

/** JSON output of `project list`: a project and the org it came from. */
export const ProjectListItemSchema = orgListItemSchema(SentryProjectSchema);

/** The field `project view` adds to each project in its JSON output. */
export const ProjectViewOutputFields = object({
  dsn: pipe(nullable(string()), description("Primary DSN")),
});

/** JSON output of `project view`: the project with its primary DSN. */
export const ProjectViewOutputSchema = looseObject({
  ...SentryProjectSchema.entries,
  ...ProjectViewOutputFields.entries,
});

/** A signal the platform of a new project supports. */
const ProjectSetupSignalSchema = object({
  name: pipe(string(), description("Signal, such as Traces")),
  usefulFor: pipe(string(), description("What the signal is useful for")),
  recommended: optional(
    pipe(
      literal(true),
      description("Set when the SDK's default setup turns the signal on"),
    ),
  ),
  docsUrl: pipe(string(), description("Docs page for the signal")),
});

/**
 * JSON output of `project create`: one created project, or an array of them
 * when several `name:platform` pairs are given.
 */
export const ProjectCreateOutputSchema = looseObject({
  project: pipe(SentryProjectSchema, description("The created project")),
  orgSlug: pipe(string(), description("Organization slug")),
  teamSlug: pipe(string(), description("Team that owns the project")),
  dsn: pipe(nullable(string()), description("Primary DSN")),
  url: pipe(string(), description("Project settings URL")),
  dryRun: DryRunOutputField,
  repository: optional(
    nullable(
      pipe(
        object({
          name: pipe(string(), description("Repository name, owner/repo")),
          linked: pipe(
            boolean(),
            description("Whether the root code mapping was created"),
          ),
        }),
        description("Repository linked to the project"),
      ),
    ),
  ),
  setup: optional(
    nullable(
      pipe(
        object({
          platform: pipe(string(), description("Platform display name")),
          docsUrl: pipe(string(), description("Setup guide")),
          wizard: optional(
            pipe(
              string(),
              description(
                "Wizard command that sets up the project, when the platform has a setup wizard",
              ),
            ),
          ),
          signals: pipe(
            array(ProjectSetupSignalSchema),
            description("Signals the platform supports"),
          ),
        }),
        description("Setup guide and signals of the project's platform"),
      ),
    ),
  ),
});

/** `project delete`: what was deleted, or what would be with `--dry-run`. */
export const ProjectDeleteOutputSchema = object({
  deleted: pipe(
    optional(literal(true)),
    description("True once the project is deleted"),
  ),
  dryRun: DryRunOutputField,
  org: pipe(string(), description("Organization slug")),
  project: pipe(string(), description("Project slug")),
  name: pipe(optional(string()), description("Project name (--dry-run)")),
  url: pipe(optional(string()), description("Project URL (--dry-run)")),
});

/** JSON output of `project unlink`. */
export const ProjectUnlinkOutputSchema = object({
  org: pipe(string(), description("Organization slug")),
  project: pipe(string(), description("Project slug")),
  repository: pipe(string(), description("Name of the unlinked repository")),
  dryRun: DryRunOutputField,
});

/** JSON output of `project unlink`. */
export type ProjectUnlinkOutput = InferOutput<typeof ProjectUnlinkOutputSchema>;
