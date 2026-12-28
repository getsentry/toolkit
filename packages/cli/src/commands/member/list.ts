/**
 * sentry member list
 *
 * List the members of an organization, or of the teams with access to a
 * project, with flexible targeting and cursor pagination.
 */

import { tableCell } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { MemberListItemSchema } from "../../generated/output-schemas/member.js";
import {
  getMemberTeams,
  listMembers,
  listMembersPaginated,
  listProjectMembers,
  type SentryMember,
} from "../../lib/api-client.js";
import { ORG_FANOUT_CONCURRENCY } from "../../lib/api/infrastructure.js";
import { sentry } from "../../lib/app-identity.js";
import { mapBounded } from "../../lib/fan-out.js";
import { CommandOutput, listOrArrayOf } from "../../lib/formatters/output.js";
import { type Column, formatTable } from "../../lib/formatters/table.js";
import {
  buildListCommand,
  buildListLimitFlag,
  formatListHuman,
  LIST_BASE_ALIASES,
  NAMED_LIST_ORG_TARGET_POSITIONAL,
  type OrgListCommandDocs,
} from "../../lib/list-command.js";
import { logger } from "../../lib/logger.js";
import {
  type BaseListFlags,
  dispatchOrgScopedList,
  jsonTransformListResult,
  type ListResult,
  type OrgListConfig,
  type WithOrg,
} from "../../lib/org-list.js";
import type { ListCommandTarget } from "../../lib/target-positional.js";

const log = logger.withTag("member.list");

/** Command key for pagination cursor storage */
export const PAGINATION_KEY = "member-list";

/** A member with its org, and its teams when they were fetched. */
type MemberWithOrg = WithOrg<SentryMember> & { teams?: string[] };

type MemberListFlags = BaseListFlags & { readonly teams: boolean };

const TEAMS_COLUMN: Column<MemberWithOrg> = {
  header: "TEAMS",
  value: (m) => tableCell((m.teams ?? []).join(", ")),
};

const MEMBER_COLUMNS: Column<MemberWithOrg>[] = [
  { header: "ORG", value: (m) => m.orgSlug || "" },
  { header: "NAME", value: (m) => tableCell(m.name) },
  { header: "EMAIL", value: (m) => tableCell(m.email) },
  {
    header: "ROLE",
    value: (m) => (m.pending ? `${m.orgRole} (invited)` : m.orgRole),
  },
];

const memberListConfig: OrgListConfig<
  SentryMember,
  MemberWithOrg,
  typeof MemberListItemSchema
> = {
  paginationKey: PAGINATION_KEY,
  entityPlural: "members",
  commandPrefix: () => sentry`member list`,
  listForOrg: (org) => listMembers(org),
  listPaginated: (org, opts) => listMembersPaginated(org, opts),
  withOrg: (member, orgSlug) => ({ ...member, orgSlug }),
  namesOf: (member) => [member.name, member.email],
  searchesNames: true,
  displayTable: (members) =>
    formatTable(
      members,
      members.some((m) => m.teams)
        ? [...MEMBER_COLUMNS, TEAMS_COLUMN]
        : MEMBER_COLUMNS,
    ),
  listForProject: (org, project) => listProjectMembers(org, project),
  schema: MemberListItemSchema,
};

const docs: OrgListCommandDocs = {
  brief: "List organization members",
  fullDescription:
    "List the members of an organization and its pending invites. With " +
    "`<org>/<project>`, list the members of the teams with access to the " +
    "project instead: the people who can be assigned its issues.\n\n" +
    "With a glob after the slash (`<org>/jane*`), only members whose name " +
    "or email matches are listed. When `<name>` or `<org>/<name>` names no " +
    "project, `<name>` matches member names and emails instead. Name " +
    "filters can't be combined with --cursor.\n\n" +
    "The member endpoints leave teams out, so `--teams` fetches each " +
    "listed member's teams, one request per member. `--fields teams` " +
    "fetches them too.\n\n" +
    "Assign an issue to a member by their email: " +
    "`sentry issue assign <issue> <email>`.\n\n" +
    "Alias: `sentry members` → `sentry member list`",
  examples: [
    {
      description: "List members (organization auto-detected)",
      run: "member list",
    },
    {
      description: "List the members of an organization",
      run: "member list my-org/",
    },
    {
      description: "List the members who can be assigned a project's issues",
      run: "member list my-org/web",
    },
    {
      description: "Only members whose name or email matches a glob",
      run: "member list 'my-org/jane*'",
    },
    {
      description: "Show the teams of each member of a project's teams",
      run: "member list my-org/web --teams",
    },
    { description: "Output as JSON", run: "member list my-org/ --json" },
  ],
};

/** Whether `--teams` or a `--fields` path under `teams` asks for teams. */
function wantsTeams(flags: MemberListFlags): boolean {
  return (
    flags.teams ||
    (flags.fields ?? []).some((f) => f === "teams" || f.startsWith("teams."))
  );
}

/**
 * Add each member's teams. Best-effort per member: one that fails is left
 * without teams.
 */
async function addTeams(members: MemberWithOrg[]): Promise<void> {
  await mapBounded(
    members,
    async (member) => {
      // `withOrg` sets the org of every listed member.
      if (!member.orgSlug) {
        return;
      }
      try {
        member.teams = await getMemberTeams(member.orgSlug, member.id);
      } catch (error) {
        log.debug(`Could not get the teams of member ${member.id}`, error);
      }
    },
    ORG_FANOUT_CONCURRENCY,
  );
}

export const listCommand = buildListCommand("member", {
  docs,
  output: {
    human: (result: ListResult<MemberWithOrg>) =>
      formatListHuman(result, memberListConfig),
    jsonTransform: (result: ListResult<MemberWithOrg>, fields?: string[]) =>
      jsonTransformListResult(result, fields),
    schema: listOrArrayOf(MemberListItemSchema),
  },
  parameters: {
    positional: NAMED_LIST_ORG_TARGET_POSITIONAL,
    flags: {
      limit: buildListLimitFlag("members"),
      teams: {
        kind: "boolean",
        brief: "Fetch each member's teams (one request per member)",
        default: false,
      },
    },
    aliases: LIST_BASE_ALIASES,
  },
  async *func(
    this: SentryContext,
    flags: MemberListFlags,
    target: ListCommandTarget,
  ) {
    const { parsed, filter } = await target.resolved;
    const result = await dispatchOrgScopedList({
      config: memberListConfig,
      cwd: this.cwd,
      flags,
      parsed,
      filter,
    });
    if (wantsTeams(flags)) {
      await addTeams(result.items);
    }
    yield new CommandOutput(result);
    // An empty result already shows its hint in the human output.
    return { hint: result.items.length > 0 ? result.hint : undefined };
  },
});
