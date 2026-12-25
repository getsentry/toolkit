# Local daemon and browser viewer

`local run` and `local serve` capture into an isolated session owned by a
background, loopback-only daemon. `--session <name>` names it, and it has the
directory's name otherwise. Both join the open session with that name and create one only when none is open, so runs at
the same time share a session. Each holds a lease on it: a session that runs
created closes when the last lease ends, and one made with `local session
create` stays open until `local session close`. A lease ends when the run gives
it back, or when the run has had no event stream open to the daemon for 15
seconds (`LEASE_GRACE_MS` in `session-store.ts`), so a run that is killed or
loses its terminal stops holding the session, while a run whose stream drops
and reconnects keeps it.
When the app cannot start, the run removes a session it created that received
nothing, instead of keeping an empty one. The daemon closes the session first
and waits for deliveries it already accepted, so an envelope still decoding at
that moment keeps the session. Closed sessions remain queryable for
three hours from the first close; each retains 500 envelopes by default. All
telemetry disappears when the daemon stops. The daemon exits on its own once it
has had no sessions, open or closed, for 30 seconds (`LOCAL_DAEMON_IDLE_GRACE_MS`
in `daemon.ts`). A `daemon start` with no session therefore stops shortly
after, and the next session command starts it again.

```sh
sentry local run --session web -- npm run dev
sentry local session list --json
sentry local tail web
sentry issue list @local/web --json
sentry event view @local/<event-id> --json
sentry trace list @local/web
sentry trace view @local/<trace-id>
sentry local envelope list web --json
sentry local session reset web
sentry local session close web
sentry local daemon status
sentry local daemon stop
```

A session doesn't need the daemon. With a non-loopback `--host`, with
`--allowed-origin`, or when the daemon can't start, the command hosts the same
control plane in its own process, on a free loopback port
(`hostLocalSessions`). The session then ends with the command, and commands
such as `local tail` can't find it. `--detach` and `--wait` still need the
daemon, and `--session` still refuses such a `--host` or `--allowed-origin`
(`joinCommandSession` in `command-session.ts`).

For an address that the session's own URL doesn't cover, such as another
`--port`, the command listens there and forwards to the session
(`session-listener.ts`):

| Request                                       | `local serve` | `local run` |
| --------------------------------------------- | ------------- | ----------- |
| `POST` of envelopes and OTLP                  | Yes           | Yes         |
| `GET /health`                                 | Yes           | Yes         |
| `GET /`, `/stream`, and the `@local` API      | Yes           | No          |
| Control API, session list, and viewer actions | No            | No          |

`GET /stream` there is the session's own stream, not the session list. With
`local serve --host 0.0.0.0`, anyone who can reach the address can read the
events.

When another receiver, such as Spotlight, already runs on port 8969, such as
one in a container, a `local run` without `--session` captures into its session
on the daemon's free port, and each app port (`app-port.ts`) also sends a copy
to that receiver. A copy that fails is dropped.

`local run --verify` with a single command holds its session itself, because it
stops after the first envelope. With `--session` or several commands, it uses
the daemon's session and checks that a trace crosses them. `--open` is refused.
A single command tries port 8969 first. When that port is busy, for example because
the daemon holds it, verify uses a free port instead, and the app gets URLs for
that port. If no event arrives in time, the timeout message names the port it
used, because an SDK that ignores `SENTRY_SPOTLIGHT` still sends to 8969. A busy
`--port` that you pass fails right away.

The daemon's plain `/stream` and `/api/<project>/envelope/`, and OTLP's
`/v1/traces` and `/v1/logs` there, take envelopes for the newest open session,
the one that `@local` reads by default. An SDK that knows only the port, such as
with `spotlight: true`, then needs no setup. These may
be addressed to another hostname, such as `10.0.2.2` from an Android emulator.
They answer 404 when no session is open.

Each session has one URL, such as `http://127.0.0.1:8969/stream/<id>`. SDKs
POST envelopes to it and viewers GET its event stream. It carries no key.
The stream first replays the envelopes the session holds, then sends a
`sentry.local.session` event, so a reader knows the replay is done. A closed
session's stream ends there; an open one goes on with new envelopes.
`local session create <name> --json` returns it as both `ingestUrl` and
`streamUrl`. The daemon also accepts `<url>/stream`, which PHP's Spotlight
transport posts to, and `<url>/api/<project>/envelope/`, which Go, Rust, Ruby,
and PHP build from a DSN such as `http://local@127.0.0.1:<port>/stream/<id>/0`.
Node.js and Python post to the URL as is. Ruby uses only the host and port
from `SENTRY_SPOTLIGHT` and posts to `/stream`, so outside `local run` the
session path is lost, and Ruby needs the DSN form. Session create and view
also return that DSN as `dsn`, on the IP address the daemon listens on, such as
`http://key@127.0.0.1:<port>/stream/<id>/0`.
`local run` gives each app a loopback port that forwards to its
session URL until the run exits, whatever path the SDK posts to. Browser
variables such as `VITE_SENTRY_SPOTLIGHT` keep the session's URL,
so a bundle or an open tab still works after a restart. `SENTRY_SPOTLIGHT` and
`SENTRY_DSN` both name the app's port. An SDK that reads both sends every
envelope twice, and the port forwards one: it drops an envelope whose items,
apart from client reports, already arrived the other way. The items must match
byte for byte, so two equal logs that an app sends the same way both stay.
`SENTRY_DSN` is `http://key@127.0.0.1:<port>/stream/0`; its path is under
`/stream`, so receivers of every version drop the spans SDKs record for their
own deliveries. The app gets no DSN when the environment sets one, also under a
framework prefix such as `NEXT_PUBLIC_SENTRY_DSN`, or when `http_proxy` is set,
since the SDK would send through the proxy. One in a dotenv file doesn't count:
dotenv loaders keep variables that are already set, so `local run` warns that
its DSN wins. In a directory whose only project file is Python's, the app gets
no DSN, since with one `sentry-python` sends only sampled traces to Spotlight.
`SENTRY_DSN` is then empty when a dotenv file there has a DSN, and unset
otherwise. An SDK that reads only `SENTRY_DSN`, such as Go's, reaches the run
only when it gets one. Outside `local run`, such SDKs take `dsn` from
`local session view <name> --json`. SDKs copy
the DSN into each envelope header, so the daemon drops the header's `dsn` key
before it stores or streams a session envelope.
Anything on the machine that can reach the daemon can read or send to any
session. Browser pages can't: the daemon answers only loopback requests, and
only loopback pages and the hosted viewer pass its origin checks. The exception
is sending events to a URL with the session's ID, which pages of any origin
can do. With the session's name, or at `/stream` and
`/api/<project>/envelope/`, they get a 403.
Use `--clientId <key>` to make session creation idempotent for retries. Once a
retained session expires, reusing its key creates a fresh session.
A session ID resolves to exactly that session. For reads, a name resolves to its newest
open session, or to its newest session when none is open. When several open sessions
share the name, read responses carry an `X-Sentry-Local-Session-Choice` header, JSON
with the chosen `id`, up to five `others` (each `id` and `createdAt`), and a `more`
count of the rest, and the CLI prints a one-line note to stderr. Close, reset, and
retention changes refuse such a name with HTTP 409 `ambiguous_session`. For control
clients it lists every match in `sessions` with its `id`, `state`, and `createdAt`;
viewer and SDK requests get the code only. The CLI reports it as a user error. Daemons from older CLIs answered every shared-name lookup with that 409.
Session lookup commands accept names quoted or as separate words. For
`envelope view`, the final argument is the envelope ID; preceding arguments
form the session name.

Without `--json`, `session list` and `envelope list` print tables. `--json`
prints the control plane's response unchanged. `envelope list` names each
envelope's item types, and `envelope view` returns one envelope's raw bytes in
base64.

The regular commands read issues, events, traces, spans, and logs through the
Sentry-compatible API under `/api/0/`, such as `sentry log list @local/web`.
There the daemon joins every retained transaction, span (v1 and v2), and error
event by trace ID, whatever process sent it, so a request that crosses
processes is one tree. A span hangs under the span its `parent_span_id` names,
or is a root when that span is not in the session. An error goes under the span
in its `contexts.trace.span_id`, else it stays on the trace. A span is failed
when its status is anything but `ok`, `unset`, `cancelled`, or `unknown`, like
Sentry's failure rate.

A session or envelope that does not exist, or that retention has
evicted, fails with a not-found error (exit code 23) that names what is missing
and the list command to run, including with `--json`.

The daemon stores its discovery token under `SENTRY_CONFIG_DIR` in an owner-only
state file. It binds only to localhost, 127.0.0.1, or ::1 and uses a nonzero port.
Requests must also use a loopback authority, so rebinding a remote hostname
to the listener cannot expose session discovery.
A second daemon cannot replace the running daemon for that config directory.
Restart preserves its configured host and port and clears all in-memory data.
Both stop and restart wait for the previous daemon to release its state and ownership
before reporting success; a rejected stop or shutdown timeout reports an error while
preserving discovery.
`daemon stop` and `daemon restart` warn about sessions that were still
capturing, and `daemon stop` lists them in `capturingSessions`. A `local run` or `local serve` attached to
one prints a single warning once the daemon is gone and stops reconnecting. A
wrapped app keeps running, but nothing captures its telemetry until the command
is restarted.
A temporarily unreachable live daemon keeps its discovery state for retries.
Discovery is stale when its recorded port refuses connections, or when a server
that is not a Local daemon answers there, even if its PID is alive. That happens
after an unclean exit with PID reuse, or while a daemon shuts down. Commands then
clear it, and the owner lock the same daemon left, and start a new daemon. A live
daemon that does not answer keeps its discovery. The error then names both
`local-control-plane.json` and `local-control-plane.owner`; delete them only after
checking that the PID is not a Sentry Local daemon.
A short ownership guard serializes claiming, stale recovery and release. If a
process dies during that critical section, startup preserves the guard and reports
its path; confirm the owning process has stopped before removing the guard and
retrying.
Startup waits through the listener retry window and preserves active startup locks.
If a server that is not a Local daemon, such as an older Spotlight, a foreground
`local serve --host 0.0.0.0`, already holds port 8969, the
daemon starts on a free port instead and prints which one. Commands find it
through the discovery file, and session URLs and DSNs carry that port. With an
explicit `--port` that such a server holds, startup fails right away and asks
you to stop it or pass another `--port`.
Concurrent foreground and managed starts join the same daemon: session creation
waits for a live foreground owner to publish authenticated discovery, even if a
competing child exits before that owner finishes binding.
Incomplete owner files receive a five-second grace period. Once safely reclaimed,
ownership is claimed under the same guard, including on the final retry.

The daemon keeps port 8969 while it retains sessions. A command that needs an
address of its own, as with `--allowed-origin`, then listens on a free port and
says so.

## Envelope retention

Each session retains 500 envelopes by default. Set a limit from
1 to 50,000 with `--max-envelopes` on `local session create`, `local run`, or
`local serve`. A `local run --session` that joins an open session leaves its
limit as it is; change it with `local session retention`. For example:

```sh
sentry local run --session web --max-envelopes 1000 -- npm run dev
sentry local session retention web --max-envelopes 2000
sentry local session retention web --json
```

Increasing the limit preserves existing envelopes, their IDs, and active streams;
previously evicted envelopes cannot be recovered. Lowering below the retained count
is rejected without changing any data. Clear envelopes first to reduce that limit.
Changing capacity does not reset the session's three-hour lifecycle retention.
Retrying session creation with the same client ID preserves its original settings.

The viewer follows the receiver's envelope limit and retains every decoded item
inside each retained envelope. Its History capacity control can update a loopback
receiver or scoped session at runtime without replacing the connection, from a
locally served viewer or trusted hosted Local origin. CLI changes also update
connected viewers.

## Browser viewer

The independently served viewer lives in `apps/local`. Run
`pnpm --filter local dev` to serve it on localhost:5173. With that viewer running,
`local run --session web --open -- npm run dev` opens its scoped stream. Production
CLI builds use <https://local.sentry.dev/>; publishing the migrated app requires
that hosting project to use Toolkit and `apps/local` as its root directory.

The Settings dialog also offers Light, Dark, and System appearance options.
The choice applies immediately and persists in the browser across reloads.
System follows the browser's `prefers-color-scheme` preference, including live
changes; the dialog shows its resolved Light or Dark appearance. An explicit
Light or Dark choice overrides it until System is selected again.
Settings also remains accessible from the connection landing without an active receiver.

On phones (under 640 pixels), the list fills the screen and an item's detail
opens in a bottom drawer. From 640 to 767 pixels, the list stacks above its
inspector. Below 768 pixels the sidebar is replaced by the ☰ navigation menu and
the **Capture actions** (⋮) menu, which open the same Settings and Switch
receiver dialogs as the sidebar.
Desktop list panes start at 40% of the workspace and stay between 256 and 640
pixels. They can be resized with a pointer or the separator’s arrow keys; Home
and End choose the bounds. Widths persist in this browser. Narrow workspaces keep
the stacked layout to preserve readable inspectors.

### Receiver connections

The viewer connects on load only when its URL carries a connection link, such
as the `?url=` link that `local run` prints or the fragment that `--open` uses.
A plain visit or reload shows the connection screen with
`http://localhost:8969/stream` filled in and waits for **Connect**.

**Recent receivers** lists the last five receivers the viewer connected to,
newest first, from `localStorage`. On the connect screen it sits to the right
of the form on wide screens and below it on phones. **Switch receiver** always
shows it below the form. Click one to
connect, or the X to forget it. A daemon session is saved as its daemon's
`/stream`, because session IDs change every run. Remote URLs with a query
string are not saved, since the query may carry a token. The viewer never
connects to a saved receiver on its own, and saves no sessions or discovery
links.

**Switch receiver** opens a modal over the current feed. Close it with its close
button, Escape, or an outside click; focus returns to its trigger. The background
is blocked while Switch receiver or Settings is open. Both dialogs scroll within
the viewport. Switching receivers checks its stream before replacing a healthy
feed. A failed or cancelled attempt keeps the existing connection and events.

The capture header keeps the selected session and project, receiver, and last
received time together. The capture state sits at the bottom of the sidebar,
above Switch receiver and Settings, with a pulsing green dot while capturing; a
collapsed sidebar shows only the dot. Below 768 pixels it sits at the bottom of
the ☰ navigation menu. Receiver connectivity shows in the header only while it
connects, reconnects, or has a problem.
**Capturing** means the receiver
accepts events; it does not indicate whether a wrapped app process is running.
**Saved capture** means ingestion has stopped. When the receiver supplies its
original expiry time, the header shows **Saved until** with that deadline. Older
receivers do not imply a new three-hour countdown when the viewer opens.

Capture actions sit at the right of the capture header as icon buttons with
tooltips. On narrow screens they are in the **Capture actions** (⋮) menu, which
opens from the bottom. On phones, an event's detail, the session picker,
filters, sort, columns, and dialogs open from the bottom too. Every
capture shows the same actions in the same order; one that does not apply stays
in place, greyed out, and says why. Each one is labeled by its scope:

- **Clear view** removes displayed events, filters, and selection from this tab.
  It leaves receiver history and capture running. **Reload capture** restores
  history still held by the receiver; trimmed or expired events cannot be restored.
- **Delete captured events** asks for confirmation before deleting receiver
  history and clearing this view. Other connected viewers receive the reset.
  This action is available only to a loopback-served viewer with existing receiver
  permissions. If deletion fails, the view stays paused and offers Reconnect.
- **Stop capture** stops scoped-session ingestion immediately: later ingestion
  receives HTTP 410, including requests whose bodies finish after Stop. A
  request that was still being read at Stop and turns out too large gets 413,
  and its `sentry.local.oversized` event reaches stream readers before the
  closing session event. Saved
  events remain readable for three hours from the first stop; retries and
  attempted ingestion do not extend that deadline. Reloading the archive does
  not resume capture. Duplicate stop requests are guarded and requests time out
  if the receiver does not respond.
- **Disconnect viewer** returns to the connection screen without stopping capture
  or deleting receiver data. Use Connect or an accepted connection link to
  resume. Ignored or unsupported URL parameters do not connect.

The workspace stays readable after capture stops or the receiver disconnects,
including empty saved captures. Empty states distinguish waiting for an app event,
filtered results, cleared views, unavailable receivers, and saved captures.
The hosted viewer can clear its displayed view, but cannot delete receiver data
or stop captures.

### Switching sessions

Human-readable `local run` and `local serve` output prints a **View events at**
link with the receiver's actual port, for example:

```text
View events at https://local.sentry.dev/?url=http%3A%2F%2Flocalhost%3A8969%2Fstream
```

Session create/view and daemon start/status summaries include the same link.
It opens the hosted viewer and connects to the daemon's address, so named
sessions appear in the picker automatically. Output for one session (`run`,
`serve`, and session create/view) also adds that
session's ID, so the viewer opens it instead of the first session:

```text
View events at https://local.sentry.dev/?url=http%3A%2F%2Flocalhost%3A8969%2Fstream&session=<id>
```

The public `url` query accepts only credential-free loopback `/stream`
addresses, and `session` is a session ID. `--open` opens this same link. The
viewer consumes both parameters at startup. JSON and NDJSON output stay unchanged.

Connect to the daemon's plain `http://127.0.0.1:8969/stream` endpoint (using its
actual host and port) to discover running sessions automatically. The viewer
selects the session a link's `session` names when the directory lists it, and
otherwise the first running session, and fills the Session picker. When the
named session is not listed, it shows "Session not found, showing <label>". If no sessions
exist yet, it waits and discovers them as they start. This works in the local
development viewer and on <https://local.sentry.dev/>. Chrome gates the hosted
viewer's requests to localhost behind its `loopback-network` permission. While
that permission is unanswered, the landing shows an **Allow access** card whose
button sends one request to the receiver's `/health` to raise Chrome's prompt.
After a block, the card explains how to turn it back on in site settings. A
viewer served from localhost never needs it. Alternatively, run either
command with `--open` to open that link on its session.
The picker groups sessions as **Capturing** and **Saved**, including sessions
created after the viewer opens. The daemon sends changes as they happen; Refresh
sessions reconnects to the list. Each row shows the last folders of the working directory;
its tooltip has the full path and session ID, and search matches both. Picking a
session replaces only the viewer's feed, searches, and selection; the daemon
retains every session's captured data. Switching back replays its retained
envelopes. Retention follows the selected session.
A failed refresh leaves the current feed readable. Expired sessions leave the list;
the viewer keeps already displayed telemetry and does not silently switch runs.

The daemon-wide `/stream` sends loopback viewers and the trusted hosted Local
origins the session list as a `sentry.local.sessions` event, on connect and
after every change. Other browser origins cannot read it. A reload drops the
picker until the next Connect. Older CLIs open the viewer with a
`#stream=…&directory=…` fragment that carries keys; the viewer still accepts it
and removes it from the URL after startup. Opening a new session
link in a tab that is already open switches to that session and clears the link
from the URL the same way. A session stream link on its own does not fill the
picker.
A receiver without sessions, such as Spotlight, still connects without a picker. The viewer reads only
`/stream/<id>` session URLs, so a daemon started by an older CLI, which uses
`/_local/v1/sessions/<id>/stream`, needs a restart after upgrading; restarting
clears its in-memory telemetry. One picker
covers one daemon, not receivers on other ports or computers.

Open **Settings** to choose app-wide appearance or change **History capacity**
for the named capture. Capacity is measured in envelopes: SDK batches that may
contain several events. It is separate from how long a stopped capture is saved.
Both a locally served viewer and local.sentry.dev (including trusted PR previews)
use the existing runtime API. The form requires a whole number from 1 to 50,000.
Increases preserve captured data, and lowering below the retained count is rejected
until enough data is deleted. The receiver rejects concurrent decreases that would
discard envelopes. Saved captures and disconnected streams are read-only.
Older daemons/receivers need an upgrade and restart to allow hosted updates.

**Events**, **Traces**, **Errors**, **Logs**, and **AI** are primary views.
The **Diagnostics** section contains Envelopes, SDK reports, Feedback, and Profiles;
SDK reports describe SDK sessions and client reports, separate from named Local
captures. Existing `/live` and `/sdks` links continue to work.

**Search this session** (Cmd/Ctrl+K) finds events across the capture and offers view
navigation. Typing there does not change the current view’s filter. Choose an event
to navigate to it, or explicitly choose **Filter [view]**. Each view also has its own
labelled filter field and **Clear filter** action. The `q` URL parameter represents
this visible view filter. Event, trace, and span selection are stored in the URL,
including `span` for waterfall drill-down, and work with browser history.

A loopback-served viewer can delete captured events and stop its scoped capture. The hosted viewer
can read the stream, update retention, and clear its own displayed feed; it cannot
reset receiver data or close sessions. Standalone retention updates require UI actions to be enabled on
the loopback receiver. Other browser origins cannot change retention. Remote HTTPS streams stay read-only.

Standalone spans and version 2 span containers populate trace waterfalls as they
arrive. Child spans remain visible before their parent or segment arrives; the
segment supplies the trace name once available. Typed span attributes supply
operation and HTTP metadata. Unsupported containers and malformed spans are
skipped by the trace view while their raw envelopes remain inspectable. Legacy
standalone spans and transaction envelopes remain supported.

Exception event titles use the current SDK exception type and message, including
when the event carries a request transaction name. Overview shows the current
exception, its causes, and stack frames with function names, source locations, and
captured source lines. Frames appear most recent first; the JSON tab preserves the
complete original payload.
Message and logging events use their message (`message` or `logentry`) as the
title. The list and inspector badge says Exception, Message, or Event by what
the event carries; its level only sets the color. Overview also shows the level,
handled state, environment, release, server name, and user. Empty contexts are
hidden.

In Events, request (`http.server`) transactions show their method and route.
Other transactions, such as pageloads, navigations, and custom `task`
transactions, show their op and transaction name.

A trace's error count is its error events: exceptions and error-level messages.
Failing spans and error-level logs are not counted again. A span or segment
named only by its HTTP method (in any case), such as a Next.js edge `GET`, gets
a target after the method. The viewer and the tail read the same attributes, in
order: `http.route`, `url.template`, `url.full`, then `url.path`. A server span
(`http.server`) shows the route or path; any other span keeps the host it called,
such as `GET api.stripe.com/v1/charges`.

Log inspectors show the message, level, and attributes. Requests summarize useful
metadata and related telemetry. Waterfall spans are keyboard-selectable and open
their own timing, attributes, original payload, and trace-related errors/logs in
the inspector; **Back to trace** returns to the waterfall and its selected span.
Raw envelopes and other diagnostic types open directly in JSON.
Envelope rows list their item types and show when the receiver accepted them,
read from the receiver's UUIDv7 SSE event ID, so reloaded history keeps its
original times. Envelopes without that ID use their `sent_at` header.
Breadcrumb and SDK last-seen times use the same local time format as the lists.

Switching or reconnecting a receiver isolates pending actions and stream callbacks
from earlier connections, including when returning to the same receiver URL.

Search and view navigation remain available for retained telemetry after a
receiver disconnects or a session closes, including raw-only envelopes. A trace
search with no matches explains how to change or clear the filter. Stopping an
empty capture keeps the workspace visible; Disconnect viewer returns to the connection screen. Waterfall failure styling uses
each span's own level, HTTP status, and SDK span status; a failed transaction does not mark healthy child
spans as failures. The AI workspace matches AI namespaces (`ai`, `gen_ai`,
`llm`), including dotted origins, rather than substrings of ordinary operations.

Local merges partial deliveries of the same span without losing captured fields
or timing, and keeps cyclic or missing-parent spans reachable in the waterfall.
AI interaction summaries reconcile step usage and pair response content with
its captured finish reason. Profile inspection can combine retained chunks from
one profiler while keeping each original chunk available. Sampled function rows
in traces use observed intervals and unambiguous captured parents; gaps between
chunks and final sample tails do not create inferred work. They are folded
under their captured span until **Show sampled functions** is used, and a trace
links its profile once even when the profile arrived in several chunks.

A trace's "N spans" counts the captured spans below its transactions and
segments, like the tail's `[N spans]`: the transaction or segment span itself and
sampled function rows are not counted.

Receiver ingestion bounds encoded bodies to 10 MiB and decoded bodies to 32 MiB.
Accepted envelopes get 200 with `{"id":"<event_id>"}`, or `{}` when the header
has no event ID, as Relay answers; sentry-elixir retries anything else.
A session keeps one copy of an error, transaction, or feedback
envelope per event ID while that copy is retained; a resent copy, such as one
from an SDK that sends to both Spotlight and a DSN, still gets 200 but is not
stored or streamed. The event ID is the
header `event_id`, else the event or transaction item's. Envelopes with no
event ID, and other item types that reuse one (replay segments share the
replay ID, and sentry-java and sentry-elixir give each check-in status the
check-in ID), are all kept.
A body that is empty, whose first line is not a JSON object, or that fails to
decompress gets 400 with an `{"error":"…"}` reason, and the receiver keeps
nothing for it. Oversized bodies get 413, unsupported media or
encoding 415, and temporary admission overload 503. SDKs drop an envelope that
gets 413 without retrying, so `local run` and `local serve` print a warning in
their tail when that happens, at most one line every five seconds. Drops in
between are counted and printed as one line when the five seconds end. Session tails
get the notice from the daemon as a `sentry.local.oversized` stream event. Envelopes whose items
are malformed remain available for raw inspection and byte-exact download through
their receiver IDs. An event item that is not JSON shows as `invalid`, not as an error.
Receivers drop `http.client` spans and breadcrumbs for requests to their own
loopback `/_local/` and `/stream` routes on the same port, which SDKs record for
their own deliveries. They do not retain an envelope that has nothing else left.
Clearing a capture invalidates pending admissions, and closing a session drains
accepted work before its final stream event.

## Verification

`pnpm --filter sentry test:e2e` builds the npm bundle and runs the CLI process
suite. `test/e2e/local.test.ts` covers concurrent startup, session isolation,
hosted-origin session discovery and isolated stream switching, retained queries, scoped browser controls, wrapped applications,
real Sentry Node SDK ingestion, restart, and singleton ownership. The Local workflow repeats these tests against
npm and native binaries on Linux, macOS, and Windows.

`pnpm --filter local test` includes viewer tests with a real receiver and SSE
connection, as well as scoped reset/close integration coverage.

### Agent-debugging fixture

`packages/cli/test/fixtures/local-agent-server.ts` is a small Hono server that
produces a normal database request, an agent/MCP trace, and an intentional
failure. It sends only to the local server unless you set `SENTRY_DSN`. Don't
run it with production credentials.

```bash
# Terminal 1: the receiver
sentry local serve --json --attributes

# Terminal 2: the fixture
SENTRY_SPOTLIGHT=http://localhost:8969/stream \
  pnpm --filter sentry run ts test/fixtures/local-agent-server.ts

# Terminal 3: one request per telemetry shape; the last one returns HTTP 500
curl http://127.0.0.1:3030/api/users/42
curl -X POST http://127.0.0.1:3030/api/agent/run \
  -H 'content-type: application/json' \
  -d '{"prompt":"Where is the rate limit configured?"}'
curl -i http://127.0.0.1:3030/api/broken
```
