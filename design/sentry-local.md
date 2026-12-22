# Sentry Local

`sentry local` shows a developer, or their coding agent, the Sentry telemetry
their app sends during development, on their own machine, with no Sentry
account.

## Intent

- No account and no login. Local works before a project exists, and events
  from an app with no DSN never reach a Sentry organization or use quota.
- No app changes where the SDK allows it. `local run` hands the app the
  receiver's address, so Node.js and Python servers send to it with no setup.
- Agents are first-class users. An agent can capture a run, query it after the
  app exits, and pick which event to open from a JSON summary, without viewing
  every event. It can read a whole trace, across every process in a session,
  without parsing envelopes.
- Telemetry stays on the machine and is temporary. It lives in memory, is
  reachable only over loopback unless the user binds a receiver to another
  interface, and ends when the daemon stops.
- Existing Sentry SDK Spotlight transports work unchanged.

## Entry points

- `sentry local run`, which wraps an app, and `sentry local serve`, which
  starts a receiver and tails its events. A bare `sentry local` runs the
  detected dev command and serves when it finds none; an explicit
  `local run` that finds none fails, so CI notices.
- `sentry local run --verify`, which checks that an app's SDK sends events,
  and with several commands or `--session`, that a trace crosses the
  services.
- `--session <name>` on `run` and `serve`, and the `sentry local session`,
  `sentry local event`, `sentry local trace`, and `sentry local envelope`
  commands that query a session.
- The organization `@local` in the regular CLI, as in
  `sentry log list @local/<session>` and `sentry trace view @local/<trace-id>`,
  which reads the daemon through a Sentry-compatible API under `/api/0/`.
- `sentry local session restart`, which restarts the processes of a
  session's runs, or only the named ones.
- `sentry local daemon start|status|stop|restart`.
- The browser viewer at <https://local.sentry.dev/>, opened with `--open`.

## Rules

- No `sentry local` command needs a login.
- The daemon listens only on loopback addresses and answers only requests
  addressed to loopback, so `--session` takes only a loopback `--host`.
- A receiver that `local serve` or `local run` starts listens on loopback
  unless the user passes another `--host`, such as `0.0.0.0` inside a
  container. It then accepts events from that interface, and `--open` is not
  available.
- A loopback-bound receiver answers only requests addressed to loopback, as
  the daemon does, except SDK ingest (`POST` to `/stream` or
  `/api/<project>/envelope/`, and its preflight), which a container or a
  tunnel may address by another hostname. A receiver bound to another
  interface answers every request it receives.
- Each session has one URL, `http://localhost:8969/stream/<id>`: SDKs post
  envelopes to it and viewers read its stream. The daemon's own `/stream`
  sends its session list and updates it as sessions start and close.
- The daemon starts on port 8969. When something that is not a Local daemon
  holds 8969, such as an older Spotlight or a plain `local serve`, and the user
  passed no `--port`, it starts on a free port and says so. Commands find the
  daemon through its discovery file, never by its port, and session URLs carry
  the port it got. A `--port` that is taken fails with an error.
- Session URLs carry no key. Any process on the machine can read or send to a
  session; browser pages can reach the daemon only from loopback origins and
  the hosted viewer.
- Browser pages can reach a receiver that `local serve` or `local run` starts
  from loopback origins and the hosted viewer, and also from the origins and
  hostnames the user lists with `--allowed-origin`. The hosted viewer can only
  read the stream and change retention, even when listed. The daemon takes no
  listed origins.
- A closed session stays queryable for three hours, and every session ends
  when the daemon stops (`sentry-local#session-retained`,
  `sentry-local#stop-clears`).
- Each session or receiver keeps its most recent envelopes, 500 by default,
  and a user can set the limit from 1 to 50,000.
- `local run` gives an app with no DSN a placeholder one, so its SDK works as
  it does with a DSN, such as linking traces across services. What the app
  sends to it is dropped on the machine. A DSN the user set is never replaced.
- `local run --session <name>` joins the open session with that name, and
  creates one only when none is open, so runs at the same time share one
  session. A run holds the session only while it runs, even when it is killed.
- A session or receiver stores and shows an error, transaction, or feedback
  once per event ID while it retains that event, so an SDK that sends to both
  Spotlight and a DSN does not show it twice. Replay segments, check-ins, logs,
  and spans are never dropped this way.
- A session name reads from its newest open session, or its newest session
  when none is open. Close, reset, and retention changes refuse a name that
  several open sessions share. A session ID always selects that session.
- `local trace view` joins a trace's spans from every process in the session
  into one tree, and shows failed spans and the trace's errors and logs in it.
  The tail line counts failed spans too.
- A missing or evicted session, event, trace, or envelope is a not-found error that
  names what is missing and the list command to run
  (`sentry-local#missing-session-exit`).
- The organization `@local` is a built-in Sentry server: the daemon, found
  through its state file, never a host from the environment or a flag. Its
  projects are sessions, by name or ID, and with no project it reads the
  newest open session, or every session that a `project:` filter in the query
  can match.
- A command on organization `@local` needs no login, and sends the daemon a
  fixed placeholder token. It never sends a stored or environment token, a
  refreshed token, or `SENTRY_CUSTOM_HEADERS`, because any local process can
  listen on the daemon's port.
- The daemon's Sentry API answers only the routes and fields that the commands
  reading `@local` send, with the shapes Sentry returns. Any other route under
  `/api/0/` is a 404 that names the route and those commands.
- One list, `LOCAL_COMMANDS`, says which commands read `@local`. Completion
  offers `@local/` for them, and any other command given `@local` stops with an
  error that names them, before it sends a request
  (`sentry-local#local-refused`).
- Nothing on `@local` falls back to Sentry: a missing event is not looked up in
  other organizations, and `--web` opens the viewer on the target's session, or
  fails when the target names none.
- Issues on `@local` are Local's own grouping of a session's errors and
  messages: by the SDK's fingerprint, else the exception types and in-app
  frames without line numbers, else the message without its numbers and IDs.
  It copies none of Sentry's enhancement rules, and the output says that it
  can differ from Sentry's.
- An issue is computed from the events the session still holds, and nothing
  about it is stored. Its counts and dates cover only those events, every
  issue is unresolved, and what a session can't know, such as an assignee,
  stays empty.
- An issue's ID is a hash of its session and grouping, so it stays the same
  as events arrive or are evicted. Its short ID is the target to type,
  `@local/<id>`.
- SDKs send logs without an ID. The daemon derives one from the log's envelope
  and its place in it, so an ID from `log list` opens the same log in
  `log view` for as long as the envelope is retained.
- `log tail` on `@local` tells new logs by ID, not by time: each process
  sends its logs in batches, so a log may arrive after newer ones of another
  process.
- A receiver that `local serve` or `local run` starts without `--session`
  serves the same routes for its buffer, as the one project `default`, on
  whatever interface it listens on, like its stream.
- `local run` records each line the app writes to stdout or stderr as a log
  in its session or receiver, as `spotlight run` does, and still passes the
  output to the terminal; `--no-capture-output` leaves the app the terminal.
  Human tails don't print those logs, so no line shows twice. With `--json`,
  the output reaches no terminal, and its lines are the log records.
- Captured output never drops a line: when 2,000 lines wait to be sent,
  `local run` pauses the app's stdout and stderr pipes until half are sent,
  and the exit wait sends the rest. Full batches of 1,000 lines go
  back-to-back and partial ones once a second, so captured output adds an
  envelope per second or per 1,000 lines, whichever comes first.
- Once a log the app sent itself repeats a line it wrote, `local run` stops
  recording its output, so an app that already logs to Sentry doesn't log
  each line twice. The match is a substring of at least 8 characters, after
  removing escapes and control characters and collapsing whitespace. Only
  a log known to come from that app counts, since another app can log the
  same text: a run that starts its own receiver gives each app its own
  ingest path (`/stream/app/<name>`). With an unknown sender, as in a session
  or an existing receiver, recording goes on, because a duplicate line is
  better than a lost one. Lines after that point are dropped, as in
  `spotlight run`, including ones the SDK doesn't log.
- A `sentry local` command started by a capturing run neither records nor
  prints captured output, so output never loops back into itself.
- `local run` with two or more quoted commands starts them together, all
  sending to one receiver. Stopping them stops every process each command
  started, not only its shell (on Windows, only the shell).
- Each process of a run has a name: the name of its `--app name=command`, or
  else its 1-based position. Two processes of a run never share
  a name. Captured output carries it as `service.name`.
- A run ends when one of its processes exits on its own, and stops the
  others. A process that `local session restart` started does not end the
  run when it exits, unless no other process is left running, so a crash can
  be fixed and restarted without restarting the rest.
- `local session restart` reaches only runs with `--session`, and only
  through the daemon: the daemon passes a restart to the run over the run's
  own leased session stream, so a run opens no listener of its own. The
  processes a run reports belong to its lease and go when it does, and
  `local session view` lists them. A restart keeps the session's name and
  telemetry.
- With one command and no `--session`, `--verify` succeeds only when the app
  sends an event (`sentry-local#verify-receives`,
  `sentry-local#verify-no-event`).
- With several commands, `--verify` succeeds only when a trace that crosses
  them arrives, by the same test as a session
  (`sentry-local#verify-commands-trace`).
- With `--session`, `--verify` succeeds only when a trace arrives in which
  one service continued another's: a segment whose parent span another
  segment sent, from any run in the session. Events and traces inside one
  service are not enough, so agents that set up several services can tell
  connected traces from separate ones
  (`sentry-local#verify-session-trace`).
- A trace check counts only what the receiver takes after the run starts.
  A receiver or session the run attaches to replays what it already holds,
  and a trace from an earlier run would pass without proving this one
  (`sentry-local#verify-commands-trace`). One service that starts a separate
  transaction under its own span also passes, because segments don't name
  the process that sent them.

## Gaps

- The daemon's Sentry API does not serve trace-meta, replays, attachments, the
  project list, attribute names or values, datasets other than errors, spans,
  and logs, or any aggregate, so `explore` needs `--field` on `@local`.
- Issue IDs change when the stack trace or message that groups them does, such
  as when a function is renamed, or a session is created again.
- Issues can't be sorted by users, and searches don't read an error's user or
  stack trace, only its tags and main fields.
- The viewer reads only the SSE stream: the hosted viewer may not read
  `/api/0` on the daemon or a receiver, and the CLI reaches only the
  daemon's, never a receiver's.
- `--web` opens a session in the viewer, not the trace, log, or event itself.
