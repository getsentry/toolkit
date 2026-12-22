# Local daemon and browser viewer

`local run --session <name>` and `local serve --session <name>` capture into an
isolated session owned by a background, loopback-only daemon. Both join the
open session with that name and create one only when none is open, so runs at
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
sentry local event list web --json
sentry local event view web <event-id> --json
sentry local trace list web
sentry local trace view web <trace-id>
sentry local envelope list web --json
sentry local session reset web
sentry local session close web
sentry local daemon status
sentry local daemon stop
```

`local run --verify` uses an ephemeral receiver and cannot be combined with
`--session` or `--open`. Invalid combinations are rejected before a receiver or
application is started. Omit `--verify` to capture into a retained daemon session.
The receiver tries port 8969 first. When that port is busy, for example because
the daemon holds it, verify uses a free port instead, and the app gets URLs for
that port. If no event arrives in time, the timeout message names the port it
used, because an SDK that ignores `SENTRY_SPOTLIGHT` still sends to 8969. A busy
`--port` that you pass fails right away. Verify prints no viewer link, because
its receiver stops after the first envelope.

Each session has one URL, such as `http://127.0.0.1:8969/stream/<id>`. SDKs
POST envelopes to it and viewers GET its event stream. It carries no key.
The stream first replays the envelopes the session holds, then sends a
`sentry.local.session` event, so a reader knows the replay is done. A closed
session's stream ends there; an open one goes on with new envelopes.
`local session create <name> --json` returns it as both `ingestUrl` and
`streamUrl`. The daemon also accepts `<url>/stream`, which PHP's Spotlight
transport posts to, and `<url>/api/<project>/envelope/`, which Go, Rust, Ruby,
and PHP build from a DSN such as `http://local@127.0.0.1:<port>/stream/<id>/0`.
Each of these also works under `<url>/app/<sender>`, which records which app of
a `local run` sent the envelope.
Node.js and Python post to the URL as is. Ruby uses only the host and port
from `SENTRY_SPOTLIGHT` and posts to `/stream`, so the session path is lost,
and Ruby needs the DSN form. When the user set `SENTRY_DSN`, `local run` gives
a Ruby app a loopback port of its own instead, which forwards to the session.
Session create and view also return the
session DSN as `dsn`, on the IP address the daemon listens on, such as
`http://key@127.0.0.1:<port>/stream/<id>/0`.
`local run --session` sets `SENTRY_DSN` to it when `SENTRY_DSN` is unset and the
app is a detected Ruby, Go, or Rust app, the command is a Go, Rust, Elixir, or
Ruby tool (`go`, `cargo`, `mix`, `iex`, `elixir`, `ruby`, `bundle`, `rails`,
`rake`, `rackup`, `puma`, `sidekiq`, `rspec`), or a project with a `Gemfile`
starts through `foreman`, `overmind`, or a `bin/` script. It warns when a
`.env`, `.env.local`, or `.env.development` file also sets `SENTRY_DSN`, since
dotenv loaders that keep existing variables then use the session DSN. Other
commands never get the session DSN: the Node.js and Python SDKs read both
variables and would send every event twice, and so does a Deno app that uses
`npm:@sentry/node`. When no DSN is set, Node.js commands get a placeholder one
that points at the run itself, which drops what arrives there, because some Node.js SDK
versions send no trace headers without a DSN. They get none when `http_proxy`
is set, since the SDK would send through the proxy. Python commands get none,
since with a DSN the SDK follows the app's sample rates. Compiled Go and Rust
binaries, and `@sentry/deno`, which never reads `SENTRY_DSN`, take `dsn` from `local session view <name> --json`
by hand. Those SDKs copy
the DSN into each envelope header, so the daemon drops the header's `dsn` key
before it stores or streams a session envelope.
Anything on the machine that can reach the daemon can read or send to any
session. Browser pages can't: the daemon answers only loopback requests, and
only loopback pages and the hosted viewer pass its origin checks.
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
Session lookup commands accept names quoted or as separate words. For `event view` and
`envelope view`, the final argument is the telemetry ID; preceding arguments
form the session name. Event lookup uses the Sentry event ID from the envelope
header, event/transaction item header, or payload, in that order; envelopes
without an event ID retain their generated envelope ID as the lookup key.
Replay SDKs send every segment of a replay with the replay ID as its event ID,
so a replay segment's lookup key is `<replay_id>:<segment_id>`.
`event view` resolves a reference in this order: the event ID equal to it; a
bare replay ID, when every event ID that starts with it is
`<reference>:<segment_id>`, opens the lowest segment; a prefix of 8 or more
characters that exactly one event ID starts with. Hex references match in any
case. A prefix that matches several events gets HTTP 409 with code
`ambiguous_event` and every matching ID in `eventIds`; the CLI reports it as an
error (exit code 23) that lists the first 10. A reference shorter than 8
characters matches no prefix, so short lookup keys keep working.

Without `--json`, `session list`, `event list`, and `envelope list` print
tables. The event table shows each ID as its shortest unique prefix of at least
8 characters, so it can be passed to `event view`. Uniqueness ignores case, like
hex references do, so IDs that differ only in case show in full and open by the
exact match. `--json` prints the control
plane's response unchanged.

Each `event list` entry keeps `envelopeId`, `eventId`, and `itemTypes`, and adds
a summary of the envelope's main item (the first event or transaction, else the
first log or span batch, else the first item), so an agent can pick what to open
without viewing every event. Events get the same `type`, `level`, and `title`
as their `local tail` line: `type` is `error` for an exception, `message` for
an event without one (`captureMessage`, Python `logging`), or the item type
(`transaction`, `log`, `span`, `session`, …). A log batch takes its `level`,
`title`, and `timestamp` from its most severe log. A span batch takes its
`timestamp` from its segment root, the span marked `is_segment`, else the
span whose parent is not in the batch, and its `title` from the tail line of
that segment, such as `GET /ok` for a request span named only `GET`. A
`feedback` item is titled with its message, not the page or request it was
sent from. A `sessions` aggregate is titled like the viewer, such as
`Session counts: 5 exited`. `level`, `title`
(cut to 200 characters), `timestamp` (ISO 8601, read like the tail reads it), and `traceId`
appear when the item has them, `count` gives the number of logs in a log batch,
or the spans in a span batch that the tail counts (`[N spans]` and
`[+N spans]`, so not the segment spans), and `receivedAt` is
when the receiver accepted the envelope. `event view` returns the same fields with the envelope.

`trace list` and `trace view` read `/sessions/<id>/traces` and
`/sessions/<id>/traces/<trace-id>`. The daemon joins every retained
transaction, span (v1 and v2), error event, and log by trace ID, whatever
process sent it, so a request that crosses processes is one tree. A span hangs
under the span its `parent_span_id` names, or is a root when that span is not in
the session. An error goes under the span in its `contexts.trace.span_id`, and a
log under its `span_id` or `sentry.trace.parent_span_id`; the rest stay on the
trace. A span is failed when its status is anything but `ok`, `unset`,
`cancelled`, or `unknown`, like Sentry's failure rate. Each list entry has
`traceId`, `root`, `rootOp`, `startTimestamp`, `durationMs` (earliest start to
latest end), `spanCount`, `failedSpanCount`, `errorCount`, and `logCount`;
`trace view` adds `spans` (the tree, in the hosted trace API's span shape, plus
`status`, `errors`, and `logs`) and the trace-level `errors` and `logs`. Trace
IDs resolve like event IDs: the whole ID or a prefix of 8 or more characters,
in any case. A prefix that matches several traces gets HTTP 409 with code
`ambiguous_trace` and every match in `traceIds`. A daemon from an older CLI
answers 404 to these routes; the CLI then asks you to run `local daemon
restart`.

`log list` reads `/sessions/<id>/logs`: every log of every retained log batch,
with or without a trace, oldest first by the log's own time. Each has `body`
(without ANSI codes) and, when the SDK sent them, `level`, `timestamp` (epoch
seconds), `traceId`, and `spanId`. The CLI applies `--level` (that level or
more severe) and `--limit` (the newest N, 100 by default) itself. `event list
--type` and `--limit`, and `trace list --limit`, also filter in the CLI, so
they work with an older daemon; a daemon from before `log list` answers 404 to
its route, and the CLI asks you to run `local daemon restart`.

A session, event, trace, or envelope that does not exist, or that retention has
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
capturing, and `daemon stop` lists them in `capturingSessions`. A `local run --session` or `local serve --session` attached to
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
`local serve`, or a `local run` without `--session`, already holds port 8969, the
daemon starts on a free port instead and prints which one. Commands find it
through the discovery file, and session URLs and DSNs carry that port. With an
explicit `--port` that such a server holds, startup fails right away and asks
you to stop it or pass another `--port`.
Concurrent foreground and managed starts join the same daemon: session creation
waits for a live foreground owner to publish authenticated discovery, even if a
competing child exits before that owner finishes binding.
Incomplete owner files receive a five-second grace period. Once safely reclaimed,
ownership is claimed under the same guard, including on the final retry.

When a managed daemon owns the requested port, plain `local run` and `local serve`
cannot use its protected receiver as a legacy `/stream` endpoint. A plain
`local run` without `--port` then captures on a free port and says so, because the
daemon keeps the default port while it retains sessions. With an explicit
`--port`, and for `local serve`, they require `--session <name>` or a different
`--port`.

## Envelope retention

Each session or plain receiver retains 500 envelopes by default. Set a limit from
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
An explicit limit also configures an existing plain receiver; ordinary attachment
preserves its current setting. Older receivers that cannot apply the flag report an
error. Retrying session creation with the same client ID preserves its original settings.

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
It opens the hosted viewer and connects to the plain receiver address, so named
sessions appear in the picker automatically. Output for one session (`run
--session`, `serve --session`, and session create/view) also adds that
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
command with `--session <name> --open` to open that link on that session.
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
A plain receiver can still connect without a picker. The viewer reads only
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
A receiver or session keeps one copy of an error, transaction, or feedback
envelope per event ID while that copy is retained; a resent copy, such as one
from an SDK that sends to both Spotlight and a DSN, still gets 200 but is not
stored or streamed. The event ID is the one `local event list` shows: the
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
their own deliveries, and to the placeholder DSN of `local run` on any port.
They do not retain an envelope that has nothing else left.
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
