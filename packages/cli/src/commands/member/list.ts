/**
 * sentry member list
 *
 * List the members of an organization, or of the teams with access to a
 * project, with flexible targeting and cursor pagination.
 */

import { tableCell } from "@sentry/toolkit-core/markdown";
import { MemberListItemSchema } from "../../generated/output-schemas/member.js";
import {
  listMembers,
  listMembersPaginated,
  listProjectMembers,
  type SentryMember,
} from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { type Column, formatTable } from "../../lib/formatters/table.js";
import {
  buildOrgListCommand,
  type OrgListCommandDocs,
} from "../../lib/list-command.js";
import type { OrgListConfig, WithOrg } from "../../lib/org-list.js";

/** Command key for pagination cursor storage */
export const PAGINATION_KEY = "member-list";

type MemberWithOrg = WithOrg<SentryMember>;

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
  displayTable: (members) => formatTable(members, MEMBER_COLUMNS),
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
    { description: "Output as JSON", run: "member list my-org/ --json" },
  ],
};

export const listCommand = buildOrgListCommand(
  memberListConfig,
  docs,
  "member",
);
