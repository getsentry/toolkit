import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { activityCommand } from "./activity.js";
import { archiveCommand } from "./archive.js";
import { assignCommand, unassignCommand } from "./assign.js";
import { commentCommand } from "./comment.js";
import { eventsCommand } from "./events.js";
import { explainCommand } from "./explain.js";
import { linkCommand } from "./link.js";
import { listCommand } from "./list.js";
import { mergeCommand } from "./merge.js";
import { planCommand } from "./plan.js";
import { prioritizeCommand } from "./prioritize.js";
import { relatedCommand } from "./related.js";
import { resolveCommand } from "./resolve.js";
import { tagsCommand } from "./tags.js";
import { unlinkCommand } from "./unlink.js";
import { unresolveCommand } from "./unresolve.js";
import { userReportsCommand } from "./user-reports.js";
import { viewCommand } from "./view.js";

export const issueRoute = buildRouteMap({
  routes: {
    list: listCommand,
    events: eventsCommand,
    tags: tagsCommand,
    activity: activityCommand,
    related: relatedCommand,
    "user-reports": userReportsCommand,
    explain: explainCommand,
    plan: planCommand,
    view: viewCommand,
    resolve: resolveCommand,
    unresolve: unresolveCommand,
    archive: archiveCommand,
    assign: assignCommand,
    unassign: unassignCommand,
    prioritize: prioritizeCommand,
    comment: commentCommand,
    merge: mergeCommand,
    link: linkCommand,
    unlink: unlinkCommand,
  },
  // `reopen` is a friendlier synonym for `unresolve`, `ignore` for `archive`.
  aliases: { reopen: "unresolve", ignore: "archive", priority: "prioritize" },
  defaultCommand: "view",
  docs: {
    brief: topLevelBrief("issue"),
    fullDescription:
      "View and manage issues from your Sentry projects.\n\n" +
      "Commands:\n" +
      "  list       List issues in a project\n" +
      "  events     List events for a specific issue\n" +
      "  tags       Show the top values of an issue tag\n" +
      "  activity   Show the activity feed and comments of an issue\n" +
      "  related    Find issues related to an issue\n" +
      "  user-reports  List the feedback users left on an issue's events\n" +
      "  view       View details of one or more issues\n" +
      "  explain    Analyze one or more issues using Seer AI\n" +
      "  plan       Generate a solution plan using Seer AI\n" +
      "  resolve    Mark an issue as resolved (optionally in a release)\n" +
      "  unresolve  Reopen a resolved issue (alias: reopen)\n" +
      "  archive    Archive/ignore an issue (alias: ignore)\n" +
      "  assign     Assign issues to a user or team\n" +
      "  unassign   Clear the assignee of issues\n" +
      "  prioritize Set the priority of issues\n" +
      "  comment    Add a comment to an issue\n" +
      "  merge      Merge 2+ issues into a single group\n" +
      "  link       Link an existing external issue\n" +
      "  unlink     Remove an external issue link\n\n" +
      "Magic selectors (available for every command that takes an issue):\n" +
      "  @latest          Most recent unresolved issue\n" +
      "  @most_frequent   Issue with the highest event frequency\n\n" +
      "Alias: `sentry issues` → `sentry issue list`",
    hideRoute: {},
  },
});
