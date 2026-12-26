/**
 * Centralized git helpers
 *
 * Low-level git primitives used across the CLI: release management,
 * version detection, and the wizards' checks before they change files.
 *
 * Uses `execFileSync` (no shell) from `node:child_process` instead of
 * `Bun.spawnSync` because this module is also used by the npm/Node
 * distribution (via esbuild bundle), where Bun APIs are shimmed but
 * `node:child_process` works natively. This avoids shell injection
 * risks and is consistent with the AGENTS.md `execSync` exception.
 */

import { execFileSync } from "node:child_process";

import { sentry } from "./app-identity.js";
import { ValidationError, validationError } from "./errors.js";
import { logger } from "./logger.js";

const log = logger.withTag("git");

/** `execFileSync` failure shape when git exits non-zero. */
type ExecFileSyncError = Error & {
  stderr?: string | Buffer;
  stdout?: string | Buffer;
};

/**
 * Return true when git stderr indicates an unknown or invalid revision ref.
 *
 * Used to surface friendly {@link ValidationError}s instead of raw git output.
 */
function isUnknownGitRefError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("stderr" in error)) {
    return false;
  }
  const stderr = String((error as ExecFileSyncError).stderr ?? "");
  return (
    stderr.includes("unknown revision") ||
    stderr.includes("bad revision") ||
    stderr.includes("ambiguous argument") ||
    stderr.includes("Invalid revision range")
  );
}

/** A file change in a commit's `patch_set`, matching the Sentry releases API. */
type GitPatchSetEntry = {
  path: string;
  type: "A" | "M" | "D";
};

/** Commit data structure matching the Sentry releases API */
export type GitCommit = {
  id: string;
  message: string;
  author_name: string;
  author_email: string;
  timestamp: string;
  repository?: string;
  patch_set?: GitPatchSetEntry[];
};

/**
 * Upper bound on captured git stdout (100 MB).
 *
 * `execFileSync` defaults to a 1 MB `maxBuffer` and throws
 * `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` once exceeded. Uncapped `git log`
 * (e.g. `getCommitLog` with `--from` and no `--max-count`) can emit far more
 * than 1 MB on a large `from..HEAD` range, so raise the limit to avoid
 * crashing on big histories. Each commit costs its full message plus one
 * line per changed file, so a range of tens of thousands of commits fits.
 */
const GIT_MAX_BUFFER = 100 * 1024 * 1024;

/**
 * Run a git command and return its stdout as git wrote it.
 *
 * Uses `execFileSync` (no shell) to avoid shell injection risks.
 * Arguments are passed as an array, not interpolated into a string.
 *
 * @param args - Git subcommand and arguments as separate strings
 * @param cwd - Working directory
 * @returns Untrimmed stdout
 * @throws On non-zero exit
 */
function gitRaw(args: string[], cwd?: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf-8",
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: GIT_MAX_BUFFER,
  });
}

/**
 * Run a git command and return trimmed stdout.
 *
 * @param args - Git subcommand and arguments as separate strings
 * @param cwd - Working directory
 * @returns Trimmed stdout
 * @throws On non-zero exit
 */
function git(args: string[], cwd?: string): string {
  return gitRaw(args, cwd).trim();
}

// ---------------------------------------------------------------------------
// Repository status
// ---------------------------------------------------------------------------

/**
 * Check if the current directory is inside a git work tree.
 *
 * @param cwd - Working directory
 * @returns true if inside a git work tree
 */
export function isInsideGitWorkTree(cwd?: string): boolean {
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    git(["rev-parse", "--is-inside-work-tree"], cwd);
    return true;
  } catch {
    return false;
  }
}

/**
 * Path of a directory inside its git work tree, such as `packages/web/`.
 *
 * @param cwd - Working directory
 * @returns The path with a trailing slash, `""` at the root of the work
 *   tree, or undefined outside a work tree
 */
export function getWorkTreePrefix(cwd?: string): string | undefined {
  try {
    return git(["rev-parse", "--show-prefix"], cwd);
  } catch (error) {
    log.debug("Could not read the path inside the git work tree", error);
    return;
  }
}

/**
 * Paths of files with uncommitted changes, and untracked files.
 *
 * Reads `git status --porcelain=v1 -z`, so paths come back verbatim, spaces
 * and shell metacharacters included. Pass them as argv entries to a
 * non-shell child process; never interpolate them into a shell string. A
 * rename or copy gives its new path only.
 *
 * @param cwd - Working directory
 * @returns The paths, or an empty list outside a work tree or when git fails
 */
export function getUncommittedOrUntrackedFilePaths(cwd?: string): string[] {
  let status: string;
  try {
    // Not `git()`: trimming would cut the leading space of an entry such as
    // ` M file`, whose first status column is blank.
    status = gitRaw(["status", "--porcelain=v1", "-z"], cwd);
  } catch (error) {
    log.debug("Could not list uncommitted files with git status", error);
    return [];
  }

  const fields = status.split("\0");
  const files: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry) {
      continue;
    }
    // Each entry is `XY <path>`. A rename or copy puts its source path in
    // the next field, which is skipped.
    if (entry[0] === "R" || entry[0] === "C") {
      i += 1;
    }
    const filePath = entry.slice(3);
    if (filePath) {
      files.push(filePath);
    }
  }
  return files;
}

/**
 * Whether `.gitignore` content has a line that is exactly `entry`, ignoring
 * whitespace around it. The wizards check this before appending, so a second
 * run doesn't add the entry again.
 */
export function gitignoreHasEntry(content: string, entry: string): boolean {
  return content.split(/\r?\n/).some((line) => line.trim() === entry);
}

// ---------------------------------------------------------------------------
// Commit info
// ---------------------------------------------------------------------------

/** A 40-character lowercase hex SHA-1. */
export const SHA1_RE = /^[0-9a-f]{40}$/;

/**
 * Normalize an already-trusted SHA (from git, a CI variable, or an event
 * payload): lowercase and accept only a valid 40-char hex SHA-1, else
 * undefined.
 */
export function normalizeSha(sha: string | undefined): string | undefined {
  const trimmed = sha?.trim().toLowerCase();
  return trimmed && SHA1_RE.test(trimmed) ? trimmed : undefined;
}

/**
 * Get the HEAD commit SHA.
 *
 * @param cwd - Working directory (defaults to process.cwd())
 * @returns 40-char commit SHA
 * @throws {ValidationError} When not inside a git repository
 */
export function getHeadCommit(cwd?: string): string {
  try {
    return git(["rev-parse", "HEAD"], cwd);
  } catch {
    throw new ValidationError(
      "Not a git repository. Run this command from within a git working tree.",
      "git",
    );
  }
}

/**
 * Check if the current repository is a shallow clone.
 *
 * @param cwd - Working directory
 * @returns true if the repository is shallow
 */
export function isShallowRepository(cwd?: string): boolean {
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    return git(["rev-parse", "--is-shallow-repository"], cwd) === "true";
  } catch {
    return false;
  }
}

/** NUL byte used as record separator in git log output */
const NUL = "\x00";

/**
 * `patch_set` type for each `--name-status` letter. `T` (type change, such as
 * file to symlink) counts as a modification. Other letters are skipped.
 */
const PATCH_SET_TYPES: Record<string, GitPatchSetEntry["type"]> = {
  A: "A",
  D: "D",
  M: "M",
  T: "M",
};

/** A `--name-status` letter. `--no-renames` leaves no rename or copy scores. */
const NAME_STATUS_RE = /^[A-Z]$/;

/**
 * Parse `git log -z --no-renames --name-status` output produced with
 * `--format=%H%x00%B%x00%aN%x00%aE%x00%aI`.
 *
 * Each commit is five NUL-terminated fields. A commit that changes files is
 * followed by `\n<status>\0<path>\0` and more `<status>\0<path>\0` pairs.
 * A commit with no file changes, such as an empty or merge commit, is
 * followed directly by the next commit's SHA.
 */
function parseCommitLogOutput(raw: string): GitCommit[] {
  const tokens = raw.split(NUL);
  const commits: GitCommit[] = [];
  let i = 0;

  while (tokens[i]) {
    const [
      id = "",
      message = "",
      authorName = "",
      authorEmail = "",
      timestamp = "",
    ] = tokens.slice(i, i + 5);
    i += 5;

    const patchSet: GitPatchSetEntry[] = [];
    let status = tokens[i]?.startsWith("\n") ? tokens[i]?.slice(1) : undefined;
    while (status !== undefined && NAME_STATUS_RE.test(status)) {
      const path = tokens[i + 1];
      const type = PATCH_SET_TYPES[status];
      if (path && type) {
        patchSet.push({ path, type });
      }
      i += 2;
      status = tokens[i];
    }

    commits.push({
      id,
      message: message.trimEnd(),
      author_name: authorName,
      author_email: authorEmail,
      timestamp,
      ...(patchSet.length > 0 && { patch_set: patchSet }),
    });
  }

  return commits;
}

/**
 * Get the commit log from HEAD, optionally limited by depth or a starting commit.
 *
 * Uses NUL-delimited output for robust parsing (commit messages can contain newlines).
 * The format string uses git's `%x00` hex escape (not literal NUL bytes) because
 * `execSync` rejects command strings containing null bytes.
 *
 * @param cwd - Working directory
 * @param options - Log options
 * @param options.from - Only include commits after this ref (uses `from..HEAD`)
 * @param options.depth - Maximum number of commits to return (default 20). Pass
 *   a non-positive value together with `from` to read the whole `from..HEAD`
 *   range without a cap. A non-positive depth without `from` still passes
 *   `--max-count` (e.g. `--initial-depth 0` yields zero commits, not all of HEAD).
 * @param options.paths - Restrict the log to commits touching these pathspecs
 *   (appended after `--`). Use for monorepos to scope a release to one subtree.
 *   With `--max-count`, the depth bounds commits *matching* the paths.
 * @returns Array of commit data matching the Sentry releases API format
 */
export function getCommitLog(
  cwd?: string,
  options: {
    from?: string | undefined;
    depth?: number | undefined;
    paths?: string[] | undefined;
  } = {},
): GitCommit[] {
  const { from, depth = 20, paths } = options;

  // Reject option-like refs so a `from` such as "--format=x" can't be parsed
  // as a git option (arg injection). Git refs cannot start with "-" anyway.
  // This is version-independent, unlike `--end-of-options` (git >= 2.24).
  // Mirrors the guard in getMergeBase.
  if (from?.startsWith("-")) {
    throw validationError(
      `--from must be a git ref, not a CLI flag (received '${from}').`,
      [sentry`release set-commits 1.0.0 --from v0.9.0`],
      "from",
      "Git refs cannot start with '-'. Tokens like '--format=x' are CLI flags, not refs — use a tag or commit (e.g. v0.9.0).",
    );
  }

  // Format: hash, raw body (%B = subject + body), author name, author email,
  // author date (ISO). With `-z --no-renames --name-status`, git separates
  // commit records and file change entries with NUL bytes and disables path
  // quoting. `%x00` avoids literal NUL bytes in argv.
  const format = "%H%x00%B%x00%aN%x00%aE%x00%aI";
  const range = from ? `${from}..HEAD` : "HEAD";
  // Drop max-count only for an explicit uncapped range read (`from` + depth <= 0).
  // A non-positive depth without `from` (e.g. `--initial-depth 0`) must still
  // pass --max-count so we don't walk all of HEAD.
  let maxCount: string[];
  if (depth > 0) {
    maxCount = [`--max-count=${depth}`];
  } else if (from) {
    maxCount = [];
  } else {
    maxCount = [`--max-count=${depth}`];
  }
  // Pathspecs go after `--`; each path is a discrete argv entry (no shell), so
  // there is no escaping/injection concern.
  const pathspec = paths && paths.length > 0 ? ["--", ...paths] : [];
  let raw: string;
  try {
    raw = git(
      [
        "log",
        "-z",
        "--no-renames",
        "--name-status",
        `--format=${format}`,
        ...maxCount,
        range,
        ...pathspec,
      ],
      cwd,
    );
  } catch (error) {
    if (from && isUnknownGitRefError(error)) {
      throw validationError(
        `Unknown git ref '${from}': not found in this repository.`,
        [
          `git rev-parse ${from}`,
          sentry`release set-commits <org>/<version> --from v0.9.0`,
        ],
        "from",
        "Range is always <ref>..HEAD — checkout the current release tag first.",
      );
    }
    throw error;
  }

  return parseCommitLogOutput(raw);
}

/**
 * Get the repository name from the "origin" remote URL.
 *
 * Parses both HTTPS and SSH remote formats:
 * - `https://github.com/owner/repo.git` → `owner/repo`
 * - `git@github.com:owner/repo.git` → `owner/repo`
 *
 * @param cwd - Working directory
 * @returns `owner/repo` string, or undefined if no origin remote
 */
export function getRepositoryName(cwd?: string): string | undefined {
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    const url = git(["remote", "get-url", "origin"], cwd);
    return parseRemoteUrl(url);
  } catch {
    return;
  }
}

/**
 * Get the raw URL of the "origin" remote.
 *
 * @param cwd - Working directory
 * @returns The remote URL, or undefined when there is no origin remote
 */
export function getRemoteUrl(cwd?: string): string | undefined {
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    return git(["remote", "get-url", "origin"], cwd);
  } catch {
    return;
  }
}

/**
 * Read a git config value, such as `user.email`.
 *
 * @returns The value, or undefined when it isn't set or git isn't installed
 */
export function getGitConfig(key: string): string | undefined {
  try {
    return git(["config", "--get", key]) || undefined;
  } catch (error) {
    log.debug(`git config ${key} unavailable`, error);
    return;
  }
}

/**
 * Get the current branch name.
 *
 * @param cwd - Working directory
 * @returns The branch name, or undefined when detached (HEAD) or not a repo
 */
export function getCurrentBranch(cwd?: string): string | undefined {
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    const ref = git(["rev-parse", "--abbrev-ref", "HEAD"], cwd);
    return ref && ref !== "HEAD" ? ref : undefined;
  } catch {
    return;
  }
}

/**
 * Compute the merge-base SHA of HEAD and the given ref.
 *
 * @param ref - The ref to find the common ancestor with (e.g. a base branch)
 * @param cwd - Working directory
 * @returns The merge-base commit SHA, or undefined when it can't be determined
 *   (unknown ref, shallow clone, not a repo).
 */
export function getMergeBase(ref: string, cwd?: string): string | undefined {
  // Reject option-like refs (a leading "-" would be parsed by git as a flag).
  if (ref.startsWith("-")) {
    return;
  }
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    return git(["merge-base", "HEAD", ref], cwd) || undefined;
  } catch {
    return;
  }
}

/**
 * Whether the commit is HEAD or one of its ancestors in the local history.
 *
 * @param commit - Commit to look for
 * @param cwd - Working directory
 * @returns false when the commit is unknown (shallow clone, rewritten history,
 *   another repository), is not an ancestor, or this is not a repository.
 */
export function isInHeadHistory(commit: string, cwd?: string): boolean {
  // Reject option-like refs (a leading "-" would be parsed by git as a flag).
  if (commit.startsWith("-")) {
    return false;
  }
  try {
    git(["merge-base", "--is-ancestor", commit, "HEAD"], cwd);
    return true;
  } catch (error) {
    log.debug(`Commit '${commit}' is not in the history of HEAD`, error);
    return false;
  }
}

/**
 * Get the short name of the "origin" remote's default branch.
 *
 * Reads `refs/remotes/origin/HEAD` (populated by `git clone`/`git remote set-head`).
 *
 * @param cwd - Working directory
 * @returns The default branch name (e.g. "main"), or undefined when unknown
 *   (not set, shallow clone, or not a repo).
 */
export function getRemoteDefaultBranch(cwd?: string): string | undefined {
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    const ref = git(["symbolic-ref", "refs/remotes/origin/HEAD"], cwd);
    const prefix = "refs/remotes/origin/";
    return ref.startsWith(prefix)
      ? ref.slice(prefix.length) || undefined
      : undefined;
  } catch {
    return;
  }
}

/** SSH remote URL pattern: git@host:owner/repo.git */
const SSH_REMOTE_RE = /:([^/][^:]+?)(?:\.git)?$/;

/** Leading slash in URL pathname */
const LEADING_SLASH_RE = /^\//;

/** Trailing .git suffix */
const DOT_GIT_SUFFIX_RE = /\.git$/;

/**
 * Parse a git remote URL to extract `owner/repo`.
 *
 * Handles HTTPS, SSH, and git:// protocols. Strips `.git` suffix.
 *
 * @param url - Remote URL string
 * @returns `owner/repo` string, or undefined if unparseable
 */
export function parseRemoteUrl(url: string): string | undefined {
  // Try URL parsing first — handles https://, ssh://, git:// protocols
  // (including ssh://git@host:port/path which would confuse the SCP regex)
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    const parsed = new URL(url);
    const path = parsed.pathname
      .replace(LEADING_SLASH_RE, "")
      .replace(DOT_GIT_SUFFIX_RE, "");
    if (path.includes("/")) {
      return path;
    }
  } catch {
    // Not a valid URL — try SCP-style format below
  }

  // SCP-style SSH format: git@github.com:owner/repo.git
  // Only matched when URL parsing fails (avoids confusion with port numbers)
  const sshMatch = url.match(SSH_REMOTE_RE);
  if (sshMatch && url.includes("@")) {
    return sshMatch[1];
  }

  return;
}

/** Host of an SCP-style remote: the part between `@` and `:`. */
const SCP_HOST_RE = /@([^:/]+)[:/]/;

/**
 * Get the lowercase host of a git remote URL, such as `github.com`.
 *
 * Handles the same forms as {@link parseRemoteUrl}.
 *
 * @param url - Remote URL string
 * @returns The host without a port, or undefined if there is none
 */
export function getRemoteHost(url: string): string | undefined {
  const host = URL.canParse(url)
    ? new URL(url).hostname
    : url.match(SCP_HOST_RE)?.[1];
  return host?.replace(/\.$/, "").toLowerCase() || undefined;
}

/** Spaces around `/` in GitLab display names (`Group / Project`). */
const REPO_SEPARATOR_RE = /\s*\/\s*/g;

/** Lowercase a repository path and drop the spaces of GitLab display names. */
function normalizeRepoPath(path: string): string {
  return path.replace(REPO_SEPARATOR_RE, "/").toLowerCase();
}

/**
 * Whether a Sentry repository is the repository at `path` (`owner/repo`, as
 * {@link parseRemoteUrl} returns it).
 *
 * GitHub and Bitbucket repositories are named `owner/repo`, so the name
 * matches. GitLab names are display names (`Group / Project`) and Azure
 * DevOps names leave out `org/project/_git/`, so for those the path of the
 * repository URL has to match, like the reference sentry-cli. A normalized
 * display name only counts when there is no URL to check, since another
 * group can have a project with the same display path.
 */
export function isSameRepository(
  repo: { name: string; url: string | null },
  path: string,
): boolean {
  const localPath = normalizeRepoPath(path);
  if (repo.name.toLowerCase() === localPath) {
    return true;
  }
  const urlPath = repo.url ? parseRemoteUrl(repo.url) : undefined;
  if (urlPath !== undefined) {
    return urlPath.toLowerCase() === localPath;
  }
  return normalizeRepoPath(repo.name) === localPath;
}

/**
 * Infer the repository name from local git remotes.
 *
 * Tries remotes in priority order: upstream → origin. Falls back to the
 * next remote if the URL can't be parsed.
 *
 * @param cwd - Working directory
 * @returns The repo name and which remote it came from, or undefined
 */
export function inferRepositoryName(
  cwd?: string,
): { name: string; remote: string } | undefined {
  for (const remote of ["upstream", "origin"]) {
    // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
    try {
      const url = git(["remote", "get-url", remote], cwd);
      const name = parseRemoteUrl(url);
      if (name) {
        return { name, remote };
      }
    } catch {
      // Remote doesn't exist, try next
    }
  }
  return;
}

/**
 * Infer the default branch from a git remote's HEAD ref.
 *
 * @param remote - The remote name (e.g., "origin", "upstream")
 * @param cwd - Working directory
 * @returns The branch name, or "main" as fallback
 */
export function inferDefaultBranch(remote: string, cwd?: string): string {
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    const output = git(["symbolic-ref", `refs/remotes/${remote}/HEAD`], cwd);
    // refs/remotes/origin/main → main
    // refs/remotes/origin/release/2.0 → release/2.0
    const prefix = `refs/remotes/${remote}/`;
    return output.startsWith(prefix)
      ? output.slice(prefix.length) || "main"
      : "main";
  } catch {
    return "main";
  }
}

// ---------------------------------------------------------------------------
// Shell completion
// ---------------------------------------------------------------------------

/** A ref or commit offered by shell completion. */
export type GitCompletion = {
  /** What the shell inserts: a ref name or a full commit SHA */
  name: string;
  /** Subject line of the commit it points at */
  subject: string;
};

/**
 * Field separator of `--format` output, NUL, which refs and SHAs cannot
 * contain. Written `%00` (`for-each-ref`) or `%x00` (`log`) in the format,
 * since an argument cannot hold a NUL byte.
 */
const FIELD_SEPARATOR = "\u0000";

/**
 * Run git for shell completion, which suggests nothing outside a work tree
 * or when git is missing rather than failing.
 *
 * @returns The output lines, split into their {@link FIELD_SEPARATOR} fields
 */
function gitLines(args: string[], cwd?: string): string[][] {
  let output: string;
  try {
    output = git(args, cwd);
  } catch (error) {
    if (error instanceof Error) {
      // Not a repository, or git is missing: there is nothing to complete
      return [];
    }
    throw error;
  }
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(FIELD_SEPARATOR));
}

/**
 * `for-each-ref` of `patterns`, most recently committed first, each by the
 * `name` format atom (`%(refname:short)`, …).
 */
function forEachRef(
  name: string,
  patterns: string[],
  cwd?: string,
): GitCompletion[] {
  return gitLines(
    [
      "for-each-ref",
      "--sort=-committerdate",
      `--format=%(refname)%00${name}%00%(subject)`,
      ...patterns,
    ],
    cwd,
  ).flatMap(([ref = "", short, subject = ""]) =>
    // `refs/remotes/origin/HEAD` names whichever branch the remote's HEAD
    // points at
    short && !ref.endsWith("/HEAD") ? [{ name: short, subject }] : [],
  );
}

/**
 * Branches, tags, and remote-tracking branches as git resolves them
 * locally (`main`, `v1.2.0`, `origin/main`), most recent first: the refs
 * a local range such as `<ref>..HEAD` can start from.
 *
 * @param cwd - Working directory
 */
export function listLocalRefs(cwd?: string): GitCompletion[] {
  return forEachRef(
    "%(refname:short)",
    ["refs/heads", "refs/tags", "refs/remotes"],
    cwd,
  );
}

/**
 * Branch and tag names as the hosting provider knows them, for flags that
 * send a ref to Sentry: local branches, remote-tracking branches without
 * their remote (`origin/main` → `main`), then tags. Each name once.
 *
 * @param cwd - Working directory
 */
export function listVcsRefs(cwd?: string): GitCompletion[] {
  const refs = [
    ...forEachRef("%(refname:lstrip=2)", ["refs/heads"], cwd),
    ...forEachRef("%(refname:lstrip=3)", ["refs/remotes"], cwd),
    ...forEachRef("%(refname:lstrip=2)", ["refs/tags"], cwd),
  ];
  const seen = new Set<string>();
  return refs.filter(({ name }) => !seen.has(name) && seen.add(name));
}

/** Most recent commits of `HEAD` offered for completion. */
const MAX_COMPLETED_COMMITS = 50;

/**
 * The latest commits of `HEAD` by full SHA, newest first.
 *
 * @param cwd - Working directory
 */
export function listRecentCommits(cwd?: string): GitCompletion[] {
  return gitLines(
    ["log", `--max-count=${MAX_COMPLETED_COMMITS}`, "--format=%H%x00%s"],
    cwd,
  ).flatMap(([sha, subject = ""]) => (sha ? [{ name: sha, subject }] : []));
}

/**
 * The `owner/repo` names of every remote, with the remote they belong to.
 *
 * @param cwd - Working directory
 * @returns Each name once, in `git remote -v` order
 */
export function listRemoteRepositories(cwd?: string): GitCompletion[] {
  const seen = new Set<string>();
  return gitLines(["remote", "-v"], cwd).flatMap(([line = ""]) => {
    const [remote, url] = line.split(/\s+/);
    const name = url ? parseRemoteUrl(url) : undefined;
    if (!(remote && name) || seen.has(name)) {
      return [];
    }
    seen.add(name);
    return [{ name, subject: remote }];
  });
}
