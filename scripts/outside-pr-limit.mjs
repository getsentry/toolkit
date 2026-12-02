/**
 * Closes a pull request from an outside contributor who already has
 * `MAX_OPEN_PULL_REQUESTS` other non-draft pull requests open, for
 * `outside-pr-limit.yml`. See CONTRIBUTING.md.
 *
 * Only pull requests with a lower number count against a new one, so when
 * someone opens a burst at once, the oldest ones stay open and the rest close.
 */

export const MAX_OPEN_PULL_REQUESTS = 10;

/** Repository permissions whose holders are not outside contributors. */
const MAINTAINER_PERMISSIONS = new Set(["admin", "maintain", "write"]);

export async function enforceOutsidePrLimit({ github, context, core }) {
  const pullRequest = context.payload.pull_request;
  const author = pullRequest.user.login;
  const { owner, repo } = context.repo;

  const { data: access } =
    await github.rest.repos.getCollaboratorPermissionLevel({
      owner,
      repo,
      username: author,
    });
  if (MAINTAINER_PERMISSIONS.has(access.permission)) {
    core.info(`${author} has ${access.permission} access; no limit applies.`);
    return;
  }

  const open = await github.paginate(github.rest.pulls.list, {
    owner,
    repo,
    state: "open",
    per_page: 100,
  });
  const older = open.filter(
    (other) =>
      other.user?.login === author &&
      !other.draft &&
      other.number < pullRequest.number,
  );
  if (older.length < MAX_OPEN_PULL_REQUESTS) {
    core.info(`${author} has ${older.length} older open pull requests.`);
    return;
  }

  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: pullRequest.number,
    body: [
      `You already have ${older.length} other open pull requests here.`,
      `[CONTRIBUTING.md](${context.serverUrl}/${owner}/${repo}/blob/HEAD/CONTRIBUTING.md) allows at most ${MAX_OPEN_PULL_REQUESTS} open non-draft pull requests per outside contributor, so this one is closed.`,
      "Reopen it when fewer of your others are open, or convert some to drafts first.",
    ].join(" "),
  });
  await github.rest.pulls.update({
    owner,
    repo,
    pull_number: pullRequest.number,
    state: "closed",
  });
  core.info(`Closed #${pullRequest.number} from ${author}.`);
}
