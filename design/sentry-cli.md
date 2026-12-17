# Sentry CLI

The `sentry` command lets a developer or a coding agent work with Sentry from
a terminal, with as little setup as the current project allows.

## Intent

- Zero config. The CLI finds the org and project from the arguments, then
  the saved defaults, then DSNs in the project, so most commands run with no
  target.
- Commands follow `gh` conventions, so a user who knows `gh` can guess them.
- Agents are first-class users. Every list and view command has JSON output
  and predictable behavior, and the CLI ships its own agent skill.
- The CLI is fast to start and to repeat, as a native binary with cached API
  responses.
- One login serves every command and `sentry mcp`.

## Entry points

- `sentry <group> <command>`, such as `sentry issue list`, `sentry issue view`,
  `sentry auth login`, and `sentry mcp`.
- Targets: `<org>/<project>`, `<org>/`, a project name, or a Sentry URL.
- `--json` on list and view commands, and `-w`/`--web` on view commands.
- The npm package `sentry`, release binaries, and the docs at
  <https://cli.sentry.dev/>. Releases also go out under the v3 names: npm
  `@sentry/cli`, PyPI `sentry-cli`, and `downloads.sentry-cdn.com/sentry-cli/`.
  Each installs the `sentry` command. The Homebrew formula
  `getsentry/tools/sentry-cli` is renamed to `getsentry/tools/sentry`.

## Rules

- An explicit target always wins over saved defaults and DSN detection.
- A command that needs a login and has none exits non-zero with a message
  that says to run `sentry auth login`.
- The CLI never prints a token in full.
- The CLI sends a token only to the server it belongs to. Files in a
  project, such as `.sentryclirc`, can pick the org and project, but never
  move a token to another server.
- Telemetry goes only to the Sentry CLI's own project, and
  `SENTRY_CLI_NO_TELEMETRY=1` or `DO_NOT_TRACK=1` turns it off.
- `-f` means `--fresh` in every command that can bypass the response cache,
  and a cached result's footer names the flag that refreshes that command.
  `sentry issue explain` and `sentry issue plan` have no `--fresh`, because
  Seer state is never cached; their `-f` is `--force`, which starts a new run.
  Download commands (`event attachment download`, `build download`,
  `replay download`) have no `--fresh` either: their `-f` is `--force`, which
  replaces an existing output file, and `replay download` always reads the
  replay past the cache, since a replay still recording keeps gaining segments.
- A command's hint (the line under its output, such as a pagination or
  cache-age notice) goes to stdout only when stdout is a terminal. When
  stdout is piped, the hint goes to stderr, so a script that captures
  stdout gets only the result. `--json` output never has a hint.
- Commands read `sentry <singular-noun> <verb>`, such as `sentry auth login`.
  A command at the top level is a shortcut, hidden from help, to one under a
  noun, except the few that act on the CLI as a whole (`sentry help`,
  `sentry api`). A command's last word is a verb, or a plural noun for a
  collection of the noun before it (`sentry issue events`). The verbs are a
  short shared list, so the same action has the same name everywhere.
- Each action is its own verb subcommand, such as `sentry issue assign` and
  `sentry issue resolve`, not one `edit` command whose flags pick the change.
- A value that a command cannot run without is a positional, never a
  required flag. Flags are optional add-ons.
- No flag makes another flag required. A flag that needs a value from
  another flag infers it or implies that flag instead.
- Magic identifiers start with `@`, such as `@latest` for an issue and `@me`
  for the logged-in user, so they never clash with an ID or a name.
- Free text, such as a comment or a feedback message, is the remaining
  words of the command, so quoting it is optional.
- Each dataset of Sentry's Explore page is queried through its noun's
  `explore` command: `sentry event explore` (errors), `sentry span explore`,
  `sentry log explore`, `sentry metric explore`, and `sentry replay explore`.
  No command picks the dataset with a flag. The older `sentry explore
  --dataset <dataset>` stays as a hidden command that runs the matching one
  and warns, naming it.
- An `explore` query with an aggregate shows its table and its chart
  together, as the Explore page does, and its JSON is `{ table, timeSeries }`.
  A query without an aggregate is a table of samples. `--time-series` only
  sets the chart's bucket size; no flag switches between a table and a chart.
- Live output is its own command, such as `sentry log tail`, not a mode flag
  on a list or view command. List and view commands return once.
- The library SDK returns an `AsyncIterable` for exactly the invocations that
  stream, in its typed methods and in `sdk.run()` alike.
- `help` works after any command path (`sentry auth help`), but the command
  never treats `help` as special while it could be a real value: a project,
  dashboard, or organization named `help` is still found. Only when the
  normal command cannot succeed, or finds nothing named `help`, does the CLI
  show that command's help, with a tip to use `--help`.
- Every `sentry wizard` question has an id, and the list of questions, their
  flags, and their `--answers` keys come from the prompts' ids, not from a
  list kept by hand. A yes/no question's flag is named after its id, the same
  in every wizard: `--replay` answers yes, `--no-replay` answers no, and an
  unset flag leaves the question to the prompt. `--answers` answers any
  question from a JSON object keyed by id, whose JSON Schema
  `sentry schema wizard answers` and the docs site publish. Questions that
  mean the same in several wizards share one id, such as
  `--continue-unsupported` and `--modify-config`, and the set of yes/no
  flags only grows by an explicit exception.
- A wizard asks only what it can't find out: an answer it can read from the
  project, such as CI config files, isn't asked. A step only a person at a
  terminal can do, such as pasting a snippet, isn't a question; without a
  terminal, the wizard prints it as a follow-up instead of stopping.

## Gaps

- Some commands still require a flag, such as `sentry alert issues create
  --name` and `sentry dashboard widget add --display`. The debug-file and
  React Native commands keep the required flags of the sentry-cli v3
  commands they mirror.

- Without a login, `sentry monitor run --check-in-margin`, `--max-runtime`,
  `--timezone`, `--failure-issue-threshold`, and `--recovery-threshold` still
  require `--schedule`: a check-in can update a monitor only with its
  schedule, and a DSN cannot read the current one.

- `sentry dashboard widget edit` and `delete` still need `--index` or
  `--title` to name the widget: the variadic `[<org/project>] <dashboard>`
  arguments they share leave no positional slot for it.

- `sentry dashboard view --refresh` keeps redrawing through a flag instead of
  its own command.
