/**
 * The words `sentry` commands may use: `sentry <singular-noun> <verb>`.
 *
 * - The top-level word is a group named after a singular noun (`issue`,
 *   `release`). A command at the top level must be in `TOP_LEVEL_COMMANDS`;
 *   any other one goes under a noun, with a hidden top-level alias if it needs
 *   a shortcut (`whoami` → `auth whoami`).
 * - The last word of a command is a verb from `VERBS` (`issue resolve`,
 *   `release set-commits`), or a plural noun for a collection that belongs to
 *   the noun before it (`issue events`, `release deploys`).
 *
 * `src/command-manifest.ts` checks the top-level commands at compile time.
 * `test/lib/command-shape.test.ts` checks the whole route tree. CODEOWNERS
 * asks for a review of every change to this file, so a new verb or exception
 * is a decision, not a side effect of the PR that needs it.
 */

/**
 * The verbs a command may be named after. A hyphenated name starts with one
 * (`set-commits`, `print-sources`). Reuse one before adding one; never add a
 * key of `VERB_SYNONYMS`.
 */
export const VERBS = [
  "add",
  "archive",
  "assign",
  "bootstrap",
  "bundle",
  "check",
  "close",
  "comment",
  "create",
  "delete",
  "deploy",
  // Infers what a project is from its files, as `platform detect` does.
  "detect",
  "diff",
  "disable",
  "download",
  // Only the commands `command-shape.test.ts` lists; a new action gets its
  // own verb instead.
  "edit",
  "enable",
  "explain",
  "finalize",
  "find",
  "fix",
  "import",
  "inject",
  "link",
  "list",
  "login",
  "logout",
  "merge",
  "plan",
  "print",
  "propose",
  "query",
  "refresh",
  "rename",
  "reset",
  "resolve",
  "restart",
  "restore",
  "run",
  "send",
  "serve",
  "set",
  "setup",
  "spam",
  "split",
  "start",
  // Reports the state of what the noun names, as `git status` does.
  "status",
  "stop",
  "switch",
  "tail",
  "unassign",
  "uninstall",
  "unlink",
  "unresolve",
  "upgrade",
  "upload",
  "view",
] as const;

/**
 * Verbs that mean the same as one in `VERBS`, and the one to use instead.
 * `buildRouteMap` already routes `show`, `ls`, `new`, `remove`, and `rm` to
 * their standard verb as aliases.
 */
export const VERB_SYNONYMS: Readonly<Record<string, (typeof VERBS)[number]>> = {
  cat: "view",
  describe: "view",
  destroy: "delete",
  display: "view",
  get: "view",
  info: "view",
  inspect: "view",
  ls: "list",
  make: "create",
  new: "create",
  remove: "delete",
  rm: "delete",
  show: "view",
};

/** Commands that stay at the top level because they act on the CLI as a whole. */
export const TOP_LEVEL_COMMANDS = [
  "help",
  "explore",
  "mcp",
  "init",
  "wizard",
  "info",
  "api",
  "schema",
] as const;

/** A command `src/command-manifest.ts` may list as a visible top-level route. */
export type TopLevelCommand = (typeof TOP_LEVEL_COMMANDS)[number];

/** Top-level groups whose plural name stays, and why. */
export const PLURAL_GROUP_EXCEPTIONS: Readonly<Record<string, string>> = {
  "code-mappings": "Keeps the sentry-cli v3 name that build scripts call",
  "debug-files": "Keeps the sentry-cli v3 name that build scripts call",
  docs: "Names the Sentry documentation as a whole",
};

/** Commands whose last word is neither a verb nor a plural noun, and why. */
export const COMMAND_NAME_EXCEPTIONS: Readonly<Record<string, string>> = {
  "auth token": "Prints the stored token, as `gh auth token` does",
  "auth whoami": "Reads as the action it runs",
  "cli completion": "Prints the completion script, as `gh completion` does",
  "cli feedback": "Reads as the action it runs, with the feedback as its words",
  "debug-files proguard uuid": "Keeps the sentry-cli v3 name",
  "dsn loader": "Changes the Loader Script settings of a key",
  "dsn rate-limit": "Sets or removes the rate limit of a key",
  "issue activity": "Lists the issue's activity, which has no plural",
  "local session retention": "Views or sets one setting of a session",
  "sourcemap react-native gradle":
    "Called by the React Native SDK's Gradle build step",
  "sourcemap react-native xcode":
    "Called by the React Native SDK's Xcode build phase",
};
