

## Sending from a file

Prefix relative file paths with `./` to distinguish them from a project target.
`--raw` sends the file without re-parsing and also accepts pre-built envelopes.

## DSN authentication

`sentry event send` authenticates with ingest via a **DSN**, not a user token.
An explicit DSN, `SENTRY_DSN`, and project auto-detection do not require login.
Passing `<project>` or `<org>/<project>` does: the CLI uses your session to
resolve the project and fetch its active DSN, then sends to ingest. If a project
has multiple active DSNs, pass the desired DSN explicitly.

The DSN is resolved in priority order:

1. A leading `<dsn>`, `<project>`, or `<org>/<project>` positional
2. `SENTRY_DSN` environment variable
3. Auto-detection from the current project (`.env`, source code, env files)

## Selecting an event from an issue

Copy a full event ID from `sentry issue events PROJ-ABC` and pass it after the
issue short ID to open that event. The issue resolves the project; omitting the
event ID selects the latest event. Invalid event IDs return an error instead of
selecting the latest event.

## Selecting an event without an ID

`sentry event view` takes the issue selectors `@latest` (the most recent
unresolved issue) and `@most_frequent`, and shows the selected issue's latest
event. Without an event ID it uses `@latest`, so `sentry event view` and
`sentry event view my-org/my-project` show the latest event of the most recent
unresolved issue. A selector looks in the given org (`my-org/@latest`) or project
(`my-org/my-project/@most_frequent`), otherwise in the auto-detected org, as it
does for `sentry issue view`.

## Attachments

`sentry event attachment list <event-id>` lists the files attached to an event,
such as screenshots and minidumps, and `sentry event view --json` includes the
same metadata. `sentry event attachment download <event-id> <attachment>`
writes one under the attachment's name in the current directory, to the path
given with `--output`, or to stdout with `--output -`. Whoever sends an event
chooses its attachment names, so the name is reduced to a plain file name (no
directories, control characters or leading dots), and an existing file is
replaced only with `--force`.

Both take the attachment's numeric ID or its file name. When several
attachments of the event have that name, the command fails and lists their IDs.

`sentry event attachment view <event-id> <attachment>` shows one in the
terminal instead. Text attachments, such as logs, are printed with terminal
control characters removed. PNG and JPEG screenshots are drawn inline on
terminals with kitty or sixel graphics, but not with `--json` or when stdout is
not a terminal. Other files, and files over 10 MB, are shown as metadata with a
hint to download them. With `--json`, the text is in `content`; with
`--fields` that leave out `content`, the file isn't downloaded.

On a terminal with colors, JSON attachments are indented and highlighted, and
text whose file extension or MIME type names a known language is highlighted.
Piped output and `--json` keep the text as it is. A line separates the
metadata table from the content, and `--quiet` (`-q`) prints only the content:
the text, or the inline image.

## Finding Event IDs

Event IDs can be found:

1. In the Sentry UI when viewing an issue's events
2. In the output of `sentry issue view` commands
3. In error reports sent to Sentry (as `event_id`)

## Explore

`sentry event explore` queries aggregate data, as a table with a chart, like the Explore page. See [Explore Queries](/explore-queries/) for the shared flags, charts, and target patterns. It queries error events.

## Sentry Local

`event view @local/<event-id>` shows an event that Sentry Local captured, with
no login: see [Query a session](./local/#query-a-session-with-local).
