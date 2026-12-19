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
  starts a receiver and tails its events.
- `sentry local run --verify`, which checks that an app's SDK sends events,
  and with several commands or `--session`, that a trace crosses the
  services.
- `--session <name>` on `run` and `serve`, and the `sentry local session`,
  `sentry local event`, `sentry local trace`, and `sentry local envelope`
  commands that query a session.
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
- Each session has one URL, `http://localhost:8969/stream/<id>`: SDKs post
  envelopes to it and viewers read its stream. The daemon's own `/stream`
  sends its session list and updates it as sessions start and close.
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
  removing escapes and control characters and collapsing whitespace. Of
  several apps, only the one whose line is closest in time to the log stops,
  and logs received before the run started don't count. Lines
  after that point are dropped, as in `spotlight run`, including ones the
  SDK doesn't log.
- A `sentry local` command started by a capturing run neither records nor
  prints captured output, so output never loops back into itself.
- `local run` with two or more quoted commands starts them together, all
  sending to one receiver, and ends when the first one exits. Stopping them
  stops every process each command started, not only its shell (on Windows,
  only the shell).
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

None.
