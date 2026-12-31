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
- Telemetry stays on the machine and is temporary. It lives in memory, can be
  read only over loopback unless the user runs `local serve` on another
  interface, and ends when the daemon stops.
- Existing Sentry SDK Spotlight transports work unchanged, and an app
  instrumented only with OpenTelemetry shows its traces and logs too.

## Entry points

- `sentry local run`, which wraps an app, and `sentry local serve`, which
  opens a session and tails its events. A bare `sentry local` runs the
  detected dev command and serves when it finds none; an explicit
  `local run` that finds none fails, so CI notices.
- `sentry local run --verify`, which checks that an app's SDK sends events,
  and with several commands or `--session`, that a trace crosses the
  services.
- `--session <name>` on `run` and `serve`, and the `sentry local session`,
  and `sentry local envelope` commands that list a session's processes and raw
  envelopes.
- `sentry local tail <session>`, which prints what a session holds as the
  terminal of `local run` showed it, then follows it.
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
  addressed to loopback, so `--session` takes only a loopback `--host`. SDK
  ingest at its plain URL is the exception.
- `local run` and `local serve` always capture into a session, so everything
  that reads one works on every run, also after it ended. Without `--session`,
  it's the open one named after the directory. A session
  only groups what processes send, and doesn't need the daemon. The daemon
  holds it so that it outlasts the command and others can join it. The command
  holds it itself, and it ends with the command, for what a shared daemon must
  not do: listen on another interface, or trust listed origins. The same goes
  for a `--verify` that needs only one event, and when no daemon can start.
- When a receiver already runs on the port, such as one in a container, a
  `local run` without `--session` still captures into its session, and sends a
  copy of what its apps send to that receiver. Other services may send there,
  and their events belong together. The copy goes through each app's own port,
  so browser code and recorded output reach only the session
  (`sentry-local#other-server-copy`).
- What an SDK sends to the daemon's port without a session goes to the newest
  open one, which `@local` also reads by default. An SDK that knows only port
  8969 then works without setup. With several sessions open, that can be the
  wrong one.
- `local serve` and `local run` listen on the `--host` and `--port` that the
  user passes, for their session only. That address takes what SDKs and OTLP
  exporters send. At `local serve` it also serves the session's stream and its
  `@local` API, so with `--host 0.0.0.0`, other machines can read the events.
  A viewer outside a container needs that. `local run` serves no events there,
  and neither serves the control API or the list of sessions
  (`sentry-local#session-listener`). `--open` needs a loopback `--host`.
- An address on loopback answers only requests addressed to loopback, as
  the daemon does, except SDK ingest (`POST` to `/stream` or
  `/api/<project>/envelope/`, and its preflight), which a container or a
  tunnel may address by another hostname. On another interface, any
  hostname works.
- Each session has one URL, `http://localhost:8969/stream/<id>`: SDKs post
  envelopes to it and viewers read its stream. The daemon's own `/stream`
  sends its session list and updates it as sessions start and close.
- OpenTelemetry exporters send traces and logs over OTLP/HTTP, in protobuf
  or JSON, to `/v1/traces` and `/v1/logs` under a session URL, under one of
  its process URLs, or under `/stream` for the newest open one. That is the same base URL as `SENTRY_SPOTLIGHT`, so
  `local run` gives it to the app as `OTEL_EXPORTER_OTLP_ENDPOINT`, with
  `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`, unless the app already sets an
  endpoint. Local serves no gRPC and no metrics (`sentry-local#otlp-ingest`).
- `local serve` also takes `/v1/traces` and `/v1/logs` on port 4318, where
  OpenTelemetry exporters send by default, for apps that `local run` didn't
  start. It feeds the session of the command, on the same host and
  with the same Host and Origin checks. The port belongs to a real collector,
  so when it isn't free, `serve` says so and starts without it, and never
  tries another port, which the app would not find. `local run` and the daemon never listen
  there: `run` gives its apps an endpoint (`sentry-local#otlp-port`).
- Local turns OTLP spans and logs into Sentry spans and logs as Relay does,
  from Relay's own test cases: each service's entry span (no parent, or a
  remote one) is a segment, deprecated attributes get the names
  `sentry-conventions` gives them, spans get a `sentry.op`, and a span with
  no name gets one from the conventions' name templates. It does not
  scrub, group, or price them, since nothing leaves the machine.
- When a Sentry SDK and OTLP sent the same span, traces and span lists show
  the SDK's values, whichever copy arrived last.
- The daemon starts on port 8969. When something that is not a Local daemon
  holds 8969, such as an older Spotlight or `local serve --host 0.0.0.0`, and the user
  passed no `--port`, it starts on a free port and says so. Commands find the
  daemon through its discovery file, never by its port, and session URLs carry
  the port it got. A `--port` that is taken fails with an error.
- Session URLs carry no key. Any process on the machine can read or send to a
  session. Browser pages can read one only from loopback origins and the
  hosted viewer.
- Pages of any origin can send events to a URL with the session's ID, which
  `local run` gives its apps, so an app on `https://myapp.local` doesn't lose
  its events without a word. At a URL that any website can guess, such as
  `/stream` or one with the session's name, only loopback pages can. Agents
  read sessions, so no website may add events to them
  (`sentry-local#page-origins`).
- With `--allowed-origin`, browser pages of the listed origins and hostnames
  can also reach the address that `local serve` or `local run` listens on. The
  hosted viewer can only read the stream there, even when listed. The daemon
  takes no listed origins.
- A closed session stays queryable for three hours, and every session ends
  when the daemon stops (`sentry-local#session-retained`,
  `sentry-local#stop-clears`).
- Each session keeps its most recent envelopes, 500 by default,
  and a user can set the limit from 1 to 50,000.
- `local run` gives every app `SENTRY_SPOTLIGHT` and a `SENTRY_DSN` that both
  send to the run, so it needs no list of SDKs or commands, and an SDK may read
  either. An SDK that reads both sends twice, and the run forwards one copy.
  That needs identical items in both copies: an SDK that sends more to
  Spotlight than to its DSN has to batch the extra items apart.
- A DSN in a dotenv file is always replaced, with a warning, so a run sends
  nothing to Sentry by accident. A DSN in the environment is the user's choice
  for this run and is kept, and one in code is out of reach.
- Python is the one exception to a DSN for every app: with one, `sentry-python`
  sends only sampled traces to Spotlight. An app whose directory has a project
  file for Python and for no other language gets none. When a dotenv file there
  has a DSN, `SENTRY_DSN` is empty instead of unset, which dotenv loaders keep.
  In a directory with several languages every app gets the DSN: Go, Rust, and
  Elixir apps can't reach the run without one, and some Node.js SDK versions
  don't link traces. Remove the exception once getsentry/sentry-python#8604 is
  released.
- `local run --session <name>` joins the open session with that name, and
  creates one only when none is open, so runs at the same time share one
  session. A run holds the session only while it runs, even when it is killed.
- One word before `--`, or with `--app`, is short for `--session` on
  `local run`. A word on its own, before an option as in
  `serve -- --port 3000`, or with other characters than a session name has, as
  in `./dev.sh -- build`, stays the command.
- A session stores and shows an error, transaction, or feedback
  once per event ID while it retains that event, so an SDK that sends to both
  Spotlight and a DSN does not show it twice. Replay segments, check-ins, logs,
  and spans are never dropped this way.
- A new session's name looks like a slug (letters, numbers, `-`, `_`, and `.`),
  so `@local/<session>` never needs quotes or its own parsing. The CLI checks
  it where a session is named, not the daemon, which older CLIs also use.
- A session name reads from its newest open session, or its newest session
  when none is open. Close, reset, and retention changes refuse a name that
  several open sessions share. A session ID always selects that session.
- `trace view @local/<trace-id>` joins a trace's spans from every process in
  the session into one tree, and shows failed spans and the trace's errors in it.
  The tail line counts failed spans too.
- A missing or evicted session or envelope is a not-found error that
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
  reading `@local` send, with the shapes Sentry returns. Their paths and query
  parameters come from the `@sentry/api` operation catalog, and the paths of the
  web pages that `--web` opens from its `matchSentryWebPage`. Any other route
  under `/api/0/` is a 404 that names the route and those commands.
- A command that reads `@local` declares `supportsLocal`. Completion
  offers `@local/` for them, and any other command given `@local` stops with an
  error that names them, before it sends a request
  (`sentry-local#local-refused`).
- Nothing on `@local` falls back to Sentry: a missing event is not looked up in
  other organizations, and `--web` opens the viewer on the session that has it.
- What `@local` does differently is one record, `LOCAL_SERVER`, which
  `serverOf(org)` returns as it does Sentry's own. A command asks that record
  what the server can do, such as whether a project is optional, and never
  whether the organization is `@local`. Only the parsing of `@local/...`
  targets and the login check look for the name.
- The daemon answers the web links the CLI builds for every server,
  `/organizations/@local/...`, with a redirect to the viewer, so commands build
  one kind of link.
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
- Searches on `@local` find what one process of a run sent by `process`, a
  field that Local fills from the process's URL. `service.name` stays what the
  app sent: OpenTelemetry apps name themselves, often `unknown_service`.
- SDKs send logs without an ID. The daemon derives one from the log's envelope
  and its place in it, so an ID from `log list` opens the same log in
  `log view` for as long as the envelope is retained.
- `log tail` on `@local` tells new logs by ID, not by time: each process
  sends its logs in batches, so a log may arrive after newer ones of another
  process.
- `local run` records each line the app writes to stdout or stderr as a log
  in its session, and still passes the output to the terminal;
  `--no-capture-output` leaves the app the terminal. The human tails of
  `local run` and `local serve` don't print those logs, so no line shows twice;
  `local tail` prints them as plain lines, because no terminal shows them. With
  `--json`, the output reaches no terminal, and its lines are the log records.
- Captured output never drops a line: when 2,000 lines wait to be sent,
  `local run` pauses the app's stdout and stderr pipes until half are sent,
  and the exit wait sends the rest. Full batches of 1,000 lines go
  back-to-back and partial ones once a second, so captured output adds an
  envelope per second or per 1,000 lines, whichever comes first.
- `local tail` only reads: it creates no session, and takes no lease, so it
  never keeps one open. On a closed session it prints what is left and exits.
- Once a log the app sent itself repeats a line it wrote, `local run` stops
  recording its output, so an app that already logs to Sentry doesn't log
  each line twice. The match is a substring of at least 8 characters, after
  removing escapes and control characters and collapsing whitespace. Only
  a log known to come from that app counts, since another app can log the
  same text. SDK envelopes don't name their process, so `local run` gives each
  app a loopback port of its own, keeps which port is whose in memory, and
  forwards what arrives there to the session. That needs nothing from the SDK
  but the host and port. With an unknown sender, such as browser code or a port that
  couldn't open, recording goes on, because a duplicate line is better than a
  lost one. Lines after that point are dropped, including ones
  the SDK doesn't log.
- When an app of `local run` fails or a signal kills it, and its SDK sent no
  fatal or unhandled error in the 5 seconds before, `local run` records one,
  with the last 50 lines the app printed, also those after recording stopped.
  The text goes in as printed: no stack trace is parsed. An exit that the run
  or the user caused is no crash. The error counts as captured output, so the
  tails of `local run` and `local serve` leave it out, and
  `--no-capture-output` turns it off.
- A `sentry local` command started by a capturing run neither records nor
  prints captured output, so output never loops back into itself.
- `local run` with two or more quoted commands starts them together, all
  sending to one session. Stopping them stops every process each command
  started, not only its shell.
- With no command, a run starts what the project's process-compose file
  names, before it looks for one dev command. The file only fills in the
  same named processes that `--app` gives, and the process-compose binary is
  never needed.
- When a run finds nothing to start, the error names the apps in the project's
  folders as `--app` options to paste. It never starts them
  (`sentry-local#suggested-apps`): in real projects such a guess is often
  wrong, incomplete, or has two apps on one port. To a person at a terminal
  it offers to write several of them to a new process-compose file, which is
  never written without a yes, over another file, or for a run to start at
  once (`sentry-local#write-process-compose`).
- A Docker Compose file is no dev command when it clearly has no app of the
  project: no service builds one or gets the project's source
  (`sentry-local#compose-without-app`). Starting only databases looks like a
  working run that never gets an event. In doubt, Compose starts, and a list
  of known database images is never kept. An image of the app that was built
  elsewhere looks like a database, so the error says how to start it anyway.
- A run starts containers next to an app only when its command says so, as
  `--app containers='docker compose up'` does: an image can be the app itself,
  and two copies clash on a port. So the command that a run suggests includes
  such a Compose file, but a run that finds a dev command doesn't mention it.
- A Makefile is read, never run, to find what to start: `make -n` runs its
  `$(shell ...)` calls. Targets that make would run side by side become
  processes only when that changes nothing else, and make still resolves what
  each one needs. What several of them need is made once, by a process that
  the others depend on. In doubt, the run starts one `make`.
- A run that starts Docker Compose, after `--`, with `--app`, or from a
  process-compose file, gives each service the variables of any other app, in a Compose file added after the user's own, and never edits
  theirs or takes over standard input (`sentry-local#docker-compose`). It adds
  no `extra_hosts`: Docker refuses to start a service that also has
  `network_mode: service:...`.
- A run tells Docker Compose to stop once, however the run ends, and waits for
  its containers; a second time, Compose kills them. Only a second Ctrl-C does
  that.
- A container can't reach loopback on Docker Engine for Linux, so there each
  service's port listens on the address of Docker's default bridge, `docker0`,
  which Docker names. The run opens it, never the daemon or a receiver, and
  never on `0.0.0.0`, a LAN address, or a bridge of the user's own. It only
  takes what SDKs and OpenTelemetry exporters post, for that one service: no
  viewer, stream, control, or `@local` route. Any container on the machine can
  post to it, and so can a machine on the same network that routes to the
  bridge through this one. Docker Desktop and its like need no such port,
  because `host.docker.internal` reaches loopback.
- A service's URLs stay the same across runs, because Compose recreates a
  container when its environment changes, and what it wrote outside a volume
  is lost. So its port comes from the project's directory and the service's
  name, and its browser URL is that port on loopback, not the session's.
- When containers can't reach the run, such as with rootless Docker, the
  command runs as it is and a warning says why.
- A process-compose field is never ignored in silence: one that decides what
  starts, or when, is an error until it is supported, and any other one is a
  warning (`sentry-local#process-compose`).
- A process waits for its `depends_on` and is stopped by its
  `readiness_probe` as process-compose does it, defaults included, so one
  file behaves the same in both. When a dependency fails, the processes that
  wait for it are skipped and the run fails: it never waits for something
  that can't happen, nor passes with a process missing.
- An `--app` runs in its `--app-cwd`, or else in the folder of the run's
  directory that has its name, or else in that directory. `@root` after the
  name, or as the name, and the name of the run's directory itself always
  mean that directory, so a command for the project's root needs no
  `--app-cwd` next to it. A command never
  needs a `cd`, which would hide the folder that decides the app's language
  and dotenv files.
- Each process of a run has a name: the name of its `--app name=command` or
  its process-compose entry, or else its 1-based position. Two processes of a run never share
  a name. Captured output carries it as `service.name`.
- In a session, each process sends to its own URL under the session's, so
  `log list @local/<session> -q process:<name>` covers SDK logs and captured
  output alike. The session's own URL still takes envelopes, with no process name.
- A run ends when one of its processes exits on its own, and stops the
  others. A process that `local session restart` started does not end the
  run when it exits, unless no other process is left running, so a crash can
  be fixed and restarted without restarting the rest. A process from a
  process-compose file ends the run only when its `availability` says so.
- `local session restart` reaches only runs in a session, and only
  through the daemon: the daemon passes a restart to the run over the run's
  own leased session stream, so a run opens no listener of its own. The
  processes a run reports belong to its lease and go when it does, and
  `local session view` lists them. A restart keeps the session's name and
  telemetry.
- `--detach` and `--wait` start the same run in a background process, always
  in a session, and return once the processes it reports have started or are
  ready. Ready means what process-compose's `readiness_probe` says; there is
  no other setting for it. The run stops when its session closes or the
  daemon stops, because nothing could reach it after that
  (`sentry-local#run-detach`).
- When a background run is killed, its apps keep running. `session close`
  names them, and a new `--detach` or `--wait` in that session is refused.
  Nothing stops them automatically, because a PID can belong to another
  process by then (`sentry-local#killed-run`). Gap: on Windows such an app
  isn't found, because the shell above it dies with the run, so a new
  `--wait` can take the old app for its own.
- With one command and no `--session`, `--verify` succeeds only when the app
  sends an event (`sentry-local#verify-receives`,
  `sentry-local#verify-no-event`).
- With Docker Compose and no `--session`, `--verify` succeeds only when each
  service that the command starts and that uses Sentry has sent an event
  (`sentry-local#verify-compose-services`). Such a service has the project's
  code, and its code or environment mentions Sentry or OpenTelemetry. When
  that can't be known, it is waited for. The ones left out are always named,
  because a service where someone forgot to add Sentry looks the same as one
  without it on purpose. When no service uses Sentry, any event counts.
- When an app is quiet for a few seconds after it answers, `--verify` visits
  its page once, because most apps send nothing before that
  (`sentry-local#verify-visits-page`). It sends one plain request, and opens a
  browser only for a person at a terminal and only when a web page answers. It takes the URL that the app
  prints or the port that a Compose service publishes, never one guessed from
  the code, and only on loopback.
- With several commands, `--verify` succeeds only when a trace that crosses
  them arrives, by the same test as a session
  (`sentry-local#verify-commands-trace`).
- With `--session`, `--verify` succeeds only when a trace arrives in which
  one service continued another's: a segment whose parent span another
  segment sent, from any run in the session. Events and traces inside one
  service are not enough, so agents that set up several services can tell
  connected traces from separate ones
  (`sentry-local#verify-session-trace`).
- A trace check counts only what the session takes after the run starts.
  A session the run joins replays what it already holds,
  and a trace from an earlier run would pass without proving this one
  (`sentry-local#verify-commands-trace`). One service that starts a separate
  transaction under its own span also passes, because segments don't name
  the process that sent them.

## Gaps

- An app that sends a span through both a Sentry SDK and an OpenTelemetry
  exporter shows it once in traces and span lists, but the tail and
  `local envelope list` show both deliveries.
- When the Sentry SDK and OpenTelemetry each trace on their own, as with
  `@sentry/node` 11, the two copies have different trace and span IDs, so
  nothing can match them and both show everywhere. Turning tracing off in one
  of the two avoids it.
- A Python app that finds a DSN in a parent directory's dotenv file sends to
  Sentry too, with no warning: `local run` looks only in the app's directory and
  its monorepo packages.
- `pydantic-settings` doesn't keep the empty `SENTRY_DSN` of a Python app. With
  `env_ignore_empty=True` it reads the dotenv file's DSN, so the app sends to
  Sentry too, and without it a field typed as a URL stops the app at startup.
- `--verify` waits for a Docker Compose job that ends on its own, unless
  another service waits for it with `service_completed_successfully`.
- Compose services are senders of a run, not its processes: `session view`,
  `session restart`, and `--wait` see one `docker compose`, and captured output
  is under its name, not the service's.
- Docker Compose gets no variables when a script or a Makefile starts it, or a
  shell command with more in it than plain words, such as quotes or `&&`, nor
  with rootless Docker or Podman on Linux.
- An app and a Compose service with the same name share it in a session.
- `local run` reads no `process_log_ready` condition, `liveness_probe`,
  restart policies, `replicas`, or templates from a process-compose file.
- The daemon's Sentry API does not serve trace-meta, replays, attachments, the
  project list, attribute names or values, datasets other than errors, spans,
  and logs, cross event queries, or any aggregate, so the `explore` commands
  need `--field` on `@local`.
- Issue IDs change when the stack trace or message that groups them does, such
  as when a function is renamed, or a session is created again.
- Issues can't be sorted by users, and searches don't read an error's user or
  stack trace, only its tags and main fields.
- The viewer reads only the SSE stream: the hosted viewer may not read
  `/api/0`, and the CLI reads only sessions that the daemon holds.
- `--web` opens a session in the viewer, not the trace, log, or event itself.
