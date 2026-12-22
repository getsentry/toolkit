

`sentry local` runs a local development server that captures Sentry SDK envelopes from your dev stack and surfaces errors, traces, and logs in real time — right in your terminal. No authentication required.

A bare `sentry local` runs your project's dev command, the one [`sentry local run`](#sentry-local-run) picks, when it finds one. Otherwise it starts the server and tails events, like `sentry local serve`. `sentry local --quiet` and `sentry local --otlp` always serve.

Most apps don't need a DSN either. If your app has no DSN configured, events flow **only** to the local server — nothing reaches your Sentry organization and no production quota is used. If a DSN *is* set, the SDK sends to both Sentry and the local server. A few features need a DSN to work; see [SDK setup](#sdk-setup).

If a Local or Spotlight server is already running on the port, the command attaches as an SSE consumer instead of starting a duplicate. It never attaches to any other process on the port, because events sent there would be lost.

## `sentry local run`

Runs a command with `SENTRY_SPOTLIGHT` set to the local server's URL. Node.js and Python SDKs read it and send envelopes to the local server with no code changes. Other runtimes need a line of setup; see [SDK setup](#sdk-setup).

If nothing is listening on the port, a server is started in the background and shut down when your command exits. If something already is — the Spotlight desktop app's own sidecar, or a `sentry local serve` in another terminal — the command attaches to it as an SSE consumer, so events still tail to your terminal either way.

The Local daemon behind `--session` is the exception: it only takes session traffic. When it holds port 8969, a plain `local run` captures on a free port and says so. An SDK that hard-codes 8969 won't reach that port, so make sure it reads `SENTRY_SPOTLIGHT`. Add `--session <name>` to capture into the daemon instead. With an explicit `--port` that the daemon holds, the command stops with an error.

It works the other way too. When another server holds 8969, such as an older Spotlight or a `local serve` in another terminal, the daemon starts on a free port and says so. Session URLs and DSNs carry that port, and `local session`, `local event`, and the other commands find the daemon without `--port`.

The same goes for a port held by another process that isn't a Local or Spotlight server, such as `python -m http.server 8969` or a listener that doesn't answer HTTP: a plain `local run` captures on a free port and says so, and with an explicit `--port`, or with `local serve`, the command stops with an error that names the port.

A `local serve` from Sentry CLI 0.35 to 0.40 doesn't identify itself as a Local server, so newer versions treat it as another process. Upgrade it to attach to it.

With no command, `local run` starts the processes of a [`process-compose.yaml`](#use-a-process-compose-file) if the project has one. Otherwise it picks a command from the project, in this order:

1. An `artisan` file (Laravel): `composer run dev` when `composer.json` has a `dev` script, as the Laravel skeleton does to start the server, queue, logs, and Vite together, or else `php artisan serve`. A `Gemfile` with `bin/rails` (Rails): `ruby bin/dev` when the app has a Ruby `bin/dev`, `sh bin/dev` for a shell one (not on Windows), or else `ruby bin/rails server`. Both come before `package.json`, whose `dev` script in these apps only starts Vite
2. `package.json` scripts: `dev`, `develop`, `serve`, then `start`
3. `manage.py`: `python manage.py runserver` (Django)
4. `app.py`, then `main.py`: a top-level `app = FastAPI(...)` runs with `python -m uvicorn <module>:app --reload`, and a top-level `app = Flask(...)` with `python -m flask --app <module>:app run`, using the variable the app is assigned to. A top-level `app` or `application` built by any call, such as `create_app()` or `myapp.get_application()`, uses the framework that the factory builds when it is defined in the same file, or else the one that `pyproject.toml` or `requirements.txt` declares. With no top-level app, a top-level `def create_app():` or `def make_app():` factory runs with `python -m uvicorn <module>:create_app --factory --reload` for FastAPI or `python -m flask --app <module>:create_app run` for Flask, when its parameters are all optional. An `async` or generic factory, or one with required parameters, runs as a script with a hint. Docstrings, strings, and comments are ignored. A file with an `if __name__ == "__main__":` block, or with no app, runs as `python <file>`, with a hint when it imports FastAPI or Flask
5. `wsgi.py`: a Flask app runs with `python -m flask --app wsgi:app run`, and a file with an `if __name__ == "__main__":` block as `python wsgi.py`
6. `FLASK_APP` set, in a directory with `app.py`, `main.py`, `wsgi.py`, `pyproject.toml`, or `requirements.txt`: `python -m flask run`
7. `Gemfile` with `config.ru`: `bundle exec rackup` (Rack, such as Sinatra). Rack 3 and Sinatra 4 need the `rackup` gem in the `Gemfile`
8. `Cargo.toml` with a `[package]` and a binary target (`src/main.rs`, `src/bin/`, `[[bin]]`, or `default-run`): `cargo run`
9. `go.mod`: `go run .`
10. `compose.yaml`, `compose.yml`, `docker-compose.yml`, or `docker-compose.yaml`: `docker compose up`
11. A `Makefile` with a `dev` target: `make dev`. Without one, the first of `start`, `serve`, `server`, `runserver`, `run-dev`, `dev-server`, `develop`, `run`, and `up` that starts a known dev server, such as `uvicorn`, `npm run dev`, or `docker compose up` without `-d`. Targets from included files are not found

When the Makefile target only runs others side by side, as `$(MAKE) -j2 api web` does, or only lists servers as prerequisites, as `dev: api web` does, each becomes [a process of its own](#start-several-apps), named after its target. Prerequisites always run, because each process is a `make <target>`: with `api: migrate`, the `api` process runs `migrate` first. The run stays one `make` process when splitting it could change what happens: with `--verify`, when two of the targets need the same other target, when the target has more commands or needs a setup step first, or when some rules come from variables or included files other than `.env`.

A `composer.json` without `artisan`, a `Gemfile` with neither `bin/rails` nor `config.ru`, a Cargo virtual workspace, and a library-only crate have no standard dev server, so pass the command after `--`. A Rails or Rust app runs on the host even when it also has a `compose.yml`; pass `-- docker compose up` to use Compose.

Python commands use the project's virtualenv even when it is not activated: `VIRTUAL_ENV`, then `.venv/`, then `venv/`. Without one, they use `python`, or `python3` when only that is on your `PATH`. The `flask --app` option needs Flask 2.2 or later; with an older Flask, pass the command after `--`. Pass a command after `--` to skip detection.

Env vars injected into the child process:

| Variable | Value |
|----------|-------|
| `SENTRY_SPOTLIGHT` | `http://localhost:<port>/stream` |
| `<PREFIX>SENTRY_SPOTLIGHT` | `http://localhost:<port>/stream` |
| `SENTRY_TRACES_SAMPLE_RATE` | `1` (unless already set) |
| `SENTRY_RELEASE` | `sentry-cli-local` (unless already set) |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://localhost:<port>/stream` (unless already set) |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf` (only with the endpoint above, unless already set) |
| `SENTRY_DSN` | For Node.js commands, a placeholder that sends nothing anywhere (unless already set, in the environment or a `.env` file) |

Some Node.js SDK versions add no trace headers to their requests without a DSN, so an app and the services it calls would show up as separate traces. The placeholder points at `local run` itself, which drops what arrives there. A DSN in a framework variable such as `NEXT_PUBLIC_SENTRY_DSN`, or in the `.env` file of a monorepo package, also counts as set, so the placeholder never replaces it. An app behind an `http_proxy` doesn't get it, because its SDK would send through the proxy. Only apps that start through Node.js or its package manager, such as `node server.js` or `npm run dev`, or from a `package.json` script get it. It only works around those Node.js SDK versions, and a DSN can make other SDKs send less: the Python SDK then follows your sample rates instead of sending everything.

The `<PREFIX>` variants put the URL where your bundler can inline it into browser code: `PUBLIC_` (SvelteKit, Astro, Qwik), `NEXT_PUBLIC_` (Next.js), `VITE_` (Vite), `NUXT_PUBLIC_` (Nuxt), `REACT_APP_` (Create React App), `VUE_APP_` (Vue CLI), and `GATSBY_` (Gatsby). The browser SDK does not read them on its own yet.

When `local run` sees `wrangler dev` and a `wrangler.json`, `wrangler.jsonc`, or `wrangler.toml`, it also adds `--var SENTRY_SPOTLIGHT:<url>`, because Wrangler does not pass process env vars to Worker code. An explicit `--var SENTRY_SPOTLIGHT:...` is kept. No project file is changed.

### App output as logs

`local run` records each line your app writes to standard output or standard error as a Sentry log, as `spotlight run` does, so the viewer shows the app's output next to its errors and traces, and `--json` gets a `log` record for each line. Your terminal still shows the output, and the terminal tail doesn't print these logs again. The app loses its terminal (see below); pass `--no-capture-output` to leave it the terminal and record only what the SDK sends.

- A line from standard output is an `info` log and a line from standard error an `error` log, as in `spotlight run`, so the viewer's Errors view lists standard error lines too. Each log has the attributes `log.iostream` (`stdout` or `stderr`), `process.command_line`, and `process.pid`.
- The log keeps the text a terminal shows: ANSI color codes are removed, and a line redrawn with a carriage return, like a progress bar, keeps its last state. Blank lines are skipped, and lines longer than 8,192 characters are split.
- Lines go to the receiver in batches of up to 1,000, one envelope at a time: a full batch goes as soon as the previous one is in, and a partial batch after a second. Each envelope counts toward `--max-envelopes`, so a quiet app adds at most one a second, and a chatty one one per 1,000 lines. A steady stream still fills the default 500 and pushes out older errors and traces, so raise `--max-envelopes` for a chatty app.
- No line is dropped. When 2,000 lines are waiting to be sent, `local run` stops reading the app's output until half of them are in, so an app that writes faster than the receiver takes waits on its writes, as it would on a slow terminal, and the terminal shows its output later too. When the app exits, the run sends every line still waiting before it ends.
- To read the output, `local run` gets it through a pipe instead of handing the app your terminal. So that Python output isn't held back until exit and color stays on, it sets `PYTHONUNBUFFERED=1` and, when standard output is a terminal, `FORCE_COLOR=1`, unless you set them or `NO_COLOR`. Other runtimes, such as Ruby or C programs, may hold output back until they exit, and tools that check for a terminal change their output or turn off interactive prompts. Lines written to standard output and standard error at nearly the same time can show in a different order than they would on a terminal.
- If your SDK already sends console or `logging` output as logs, such as with `consoleLoggingIntegration` or Python's `enable_logs`, `local run` stops recording the app's output once one of those logs repeats a line the app wrote: a log body of 8 or more characters found in one of the app's latest 10,000 lines. Both are compared without ANSI escapes and other control characters, with runs of whitespace as one space, so a colored line or a logger's prefix, like `INFO:root:`, still matches. The lines recorded before that arrive twice. Only the app that sent the log stops: a run that starts its own receiver gives each app its own `SENTRY_SPOTLIGHT` path (`/stream/app/<name>`) to tell them apart. When the sender isn't known, recording goes on, so those lines arrive twice. That is the case in a session, with a receiver that was already running, and for SDKs that don't send to that path, such as Ruby's.
- After that point, as with `spotlight run`, the app's lines that its SDK doesn't log are lost from the logs, such as a crash's stack trace printed to standard error or output from a library that doesn't use the logger. Without `--json`, the terminal still shows them. With `--json`, they reach neither standard output nor the terminal, only the logs the SDK sends; pass `--no-capture-output` to keep them on the terminal instead.
- A `sentry local` command that your app starts, such as a `local run` in its `dev` script, leaves the output alone, since the outer run already records it.

`--verify` never records output, since a log from the app's own output would count as its first event.

### Stop after a set time with `--timeout`

`sentry local run --timeout <seconds> -- <command>` stops your app after that many seconds and exits 124, as GNU `timeout` does, whatever exit code the app gives when it stops. If the app exits on its own first, `local run` exits with the app's code.

### Check your setup with `--verify`

`sentry local run --verify -- <command>` starts your app, waits for its first event, then stops it. It exits 0 once the SDK sends telemetry: any item other than a session or client report or, with `--filter`, an item that `--filter` would show in the tail. It fails if the app exits, crashes, or sends nothing within the timeout (30 seconds, or `--timeout <seconds>`). When port 8969 is busy, it verifies on a free port.

A Cloudflare Worker sends nothing until it handles a request, so send one to it while `--verify` waits.

### Start several apps

Pass `--app name=command` once per app to start them together, as in `sentry local run --app web='npm run dev' --app api='python manage.py runserver'`. Each runs through the shell (`sh -c`, or `cmd.exe /c` on Windows), so `cd web && npm run dev` works, and each gets the same variables and sends to the same local server. Wrangler's `--var` is added only to a single command.

Two or more quoted commands after `--`, as in `sentry local run -- 'npm run dev' 'python manage.py runserver'`, start together the same way. A run is read this way only when every argument after `--` contains a space; anything else is one command and its arguments, as before. Pass commands with `--app` or after `--`, not both.

Each command is a process with a name. An `--app` takes the name before its first `=`, which has letters, digits, `_`, and `-`, so `--app api='FOO=1 python app.py'` runs `FOO=1 python app.py` as `api`. A command after `--` is named by its position, `1`, `2`, and so on, and a single command is `1`. One `--app` is a named shell command too. With several, each line on the terminal starts with its process's name, and recorded lines carry the name as the `service.name` attribute. With `--no-capture-output`, each app keeps the terminal and its lines show as they are.

The run ends when a process exits on its own and stops the others, with that process's exit code. A process that `sentry local session restart` started is the exception: when it exits, the run keeps going so you can fix it and restart it again, and it ends only when no process is left running.

### Use a process-compose file

In a directory with a `process-compose.yml` or `process-compose.yaml`, `sentry local run` and a bare `sentry local` start its processes, as if each were an `--app` with the same name. [process-compose](https://f1bonacc1.github.io/process-compose/) itself isn't needed. Its docs describe the file: [processes and their dependencies](https://f1bonacc1.github.io/process-compose/launcher/), [readiness probes](https://f1bonacc1.github.io/process-compose/health/), and [variables and `.env`](https://f1bonacc1.github.io/process-compose/configuration/).

What is different here:

- **Some fields stop the run with an error**, because they decide what starts or when: `replicas` above 1, `is_daemon`, `extends`, `shell`, the `process_log_ready` condition, `{{ }}` templates, and a `process-compose.override.yaml`. Pass commands with `--app` or after `--` to start without the file.
- **Other fields that have no effect give a warning**, such as `liveness_probe` and `shutdown`.
- **Processes are never restarted on their own**, so `availability.restart: always` and `on_failure` only give a warning, and a process that its `readiness_probe` stops stays stopped.
- **A skipped process fails the run.** A process is skipped when one it depends on failed.
- **`SENTRY_SPOTLIGHT` always points at the run's own server**, whatever the file sets.

Unlike with `--app`, a process that exits doesn't stop the others, unless its `availability` says so. The run ends when all have exited.

### Check that a trace crosses services

With several commands, or with `--session <name>`, `--verify` checks that your services are connected instead of waiting for the first event: it exits 0 once a trace arrives in which one service continued another's, such as an API request whose parent span is the browser's `fetch`, and stops the apps. A transaction or segment span counts when its parent span arrived from another segment. Start the services together, as in the examples above, and send a request that crosses them.

For services that start separately, such as in another terminal or a container, run each one with `--verify` and the same `--session` name. Each run checks every service in the session, and stops its own app once the trace arrives.

Events and traces inside one service don't count. If the timeout passes first (30 seconds, or `--timeout <seconds>`), the error says what arrived: no spans, a segment whose parent span never arrived (the calling service doesn't send here), or traces that never cross. To connect a browser to an API, see **Features that need a DSN** under [SDK setup](#sdk-setup).

## SDK setup

**Node.js and Python servers.** Nothing to do. They read `SENTRY_SPOTLIGHT`.

**Ruby.** Nothing to do with `sentry-ruby` 5.20 or later. It reads `SENTRY_SPOTLIGHT` as the URL to send to.

**PHP.** `sentry-php` 4.11 or later reads `SENTRY_SPOTLIGHT` from `$_SERVER`, which not every server fills from the environment. To be sure, pass it in your `\Sentry\init()` options:

```php
\Sentry\init([
    'dsn' => '...',
    'spotlight' => getenv('SENTRY_SPOTLIGHT'),
]);
```

On Laravel, uncomment this line in `config/sentry.php`:

```php
'spotlight' => env('SENTRY_SPOTLIGHT', false),
```

**Go and Rust.** Their SDKs have no Spotlight support. With `--session`, `local run` hands them the session's DSN; see [Daemon-owned sessions](#daemon-owned-sessions). Without it, point the DSN at the local server's regular Sentry ingest path, and pin the port so the two match: set `SENTRY_DSN=http://key@localhost:8970/0` and run `sentry local run --port 8970`. Without `--port`, a run moves to a free port when the Local daemon holds 8969, and the daemon drops DSN-style posts, so events would vanish without an error. Everything the SDK sends then goes to the local server, so leave your real DSN out while you do this.

When a run ends and nothing reached Sentry Local, `local run` says so and names the likely cause, such as an SDK that ignores `SENTRY_SPOTLIGHT`, with a link to these docs. When a coding agent runs it, it also prints numbered steps to debug the setup until events arrive, such as rerunning with `--verify`. Housekeeping such as SDK sessions and client reports, and the lines `local run` records from the app's output, don't count.

**Browser apps** (Next.js, Vite, and other bundlers). Pass the prefixed variable to the Spotlight integration in your client config:

```ts
// Next.js: instrumentation-client.ts
const spotlight = process.env.NEXT_PUBLIC_SENTRY_SPOTLIGHT;
// Vite: const spotlight = import.meta.env.VITE_SENTRY_SPOTLIGHT;

Sentry.init({
  dsn: "...",
  integrations: spotlight
    ? [Sentry.spotlightBrowserIntegration({ sidecarUrl: spotlight })]
    : [],
});
```

**Cloudflare Workers.** `@sentry/cloudflare` ignores the `SENTRY_SPOTLIGHT` binding in the build that Wrangler bundles. Send through `tunnel` instead, with a DSN set. A placeholder DSN works, because the tunnel sends everything to the local server:

```ts
export default Sentry.withSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN ?? (env.SENTRY_SPOTLIGHT ? "https://local@localhost/0" : undefined),
    tunnel: env.SENTRY_SPOTLIGHT,
    // Local capture still works through tunnel. This only stops a second
    // copy of each event when a bundler picks the SDK's dev build.
    spotlight: false,
  }),
  app,
);
```

While `local run` is active, `tunnel` sends Worker events only to the local server, even with a real DSN.

**Features that need a DSN.** Without one, the browser SDK drops session replays and does not add trace headers to its requests, so browser and server traces do not link. The Python SDK drops logs still buffered when the process exits; setting a DSN keeps them, but then your sample rates apply. `local run` gives Node.js servers a placeholder DSN, but can't set the browser's. Set one such as `https://local@localhost/0` there while you run under `local run`, and send through `tunnel` instead of the integration, so nothing goes to the placeholder and nothing arrives twice:

```ts
Sentry.init({
  dsn: spotlight ? "https://local@localhost/0" : "...",
  tunnel: spotlight,
});
```

If an SDK sends to both Spotlight and a DSN on the same receiver, Local keeps the first copy of each error, transaction, and feedback, matched by event ID. Logs carry no event ID, so they still show twice. Spans show once in traces and span lists, matched by trace and span ID, but twice in the live tail and `sentry local event list`.

If your backend runs on a different origin than the page, even just another port, also add it to `tracePropagationTargets`. By default the browser SDK adds trace headers only to same-origin requests, so without it browser and server traces still do not link. The backend's CORS settings must allow the `sentry-trace` and `baggage` headers:

```ts
Sentry.init({
  dsn: spotlight ? "https://local@localhost/0" : "...",
  tunnel: spotlight,
  // Your API server, when it is not on the page's origin
  tracePropagationTargets: ["http://localhost:8000"],
});
```

**Custom dev origins.** The local server accepts browser requests from `localhost`, `127.0.0.1`, and `[::1]` on any port, and from the hosted viewer. A browser app served from another origin, such as `https://myapp.local` or a tunnel, needs `--allowed-origin` (`-A`), as in `sentry local run -A https://myapp.local -- npm run dev`. On a loopback `--host`, the server reads and controls only through a loopback address such as `http://localhost:8969`; SDKs can still send events to it under any hostname, such as `host.docker.internal` from a container.

A full origin such as `https://myapp.local:3000` matches only that scheme, host, and port. A bare hostname such as `myapp.local` matches that host on any scheme and port. There are no wildcards, so `myapp.local` doesn't match `api.myapp.local`. Repeat the flag or separate values with commas. A listed origin gets the same access as a `localhost` page: it can send envelopes, read the event stream and single envelopes, clear events, and change retention. `-A` applies only to a server the command starts: it can't be combined with `--session`, and a server already running on the port keeps its own allowed origins.

**OpenTelemetry.** An app instrumented with an OpenTelemetry SDK and its OTLP exporter needs no Sentry SDK. `local run` points the exporter at the receiver or session through `OTEL_EXPORTER_OTLP_ENDPOINT`, and the exporter posts traces to `/v1/traces` and logs to `/v1/logs` under it. Local takes OTLP over HTTP, in protobuf or JSON, and converts it to Sentry spans and logs the way Relay does: each service's entry span becomes a segment, deprecated attribute names get their current names, and spans get an operation such as `http.server` or `db`. gRPC and metrics are not supported. If the app sets its own `OTEL_EXPORTER_OTLP_ENDPOINT`, it keeps it. A signal-specific variable such as `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` also takes precedence over the injected endpoint. If an app sends the same spans through both a Sentry SDK and an OTLP exporter, traces and span lists show each span once. The live tail and `sentry local event list` show what arrived, so they list both copies.

This needs both copies to have the same trace and span IDs, as in version 10 of the Node.js SDK when the exporter is passed to `openTelemetrySpanProcessors`. When the Sentry SDK and OpenTelemetry each trace on their own, their IDs differ and both copies show everywhere. The Node.js SDK does this from version 11. To avoid it, turn tracing off in one of the two, for example by leaving `tracesSampleRate` unset.

For an app that `local run` doesn't start, such as one you run from an IDE, start the server with `sentry local serve --otlp`. It then also listens on port 4318, where OpenTelemetry exporters send over HTTP by default, so the app needs no endpoint. If the app's exporter defaults to gRPC (port 4317), set `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`. The command fails if something else holds 4318, such as an OpenTelemetry Collector, or if a server already runs on the main port. `--otlp` can't be combined with `--session`.

**Not supported yet.** The Next.js edge runtime (`@sentry/vercel-edge`) has no Spotlight support. Edge errors still arrive through the Node.js server, but edge messages and logs do not.

## Browser UI

Use `--open` (`-o`) with `sentry local` or `sentry local run` to launch the Sentry Local UI ([local.sentry.dev](https://local.sentry.dev)) in your browser. The UI connects to the local receiver via the loopback stream endpoint and provides a visual workspace for browsing errors, traces, logs, and AI spans captured during the session.

The viewer connects on load only from a link: the **View events at** link that `local run` and `local serve` print, or the one `--open` opens. Opening the receiver itself, such as `http://localhost:8969/`, redirects to that link. A plain visit to local.sentry.dev shows a connect screen with `http://localhost:8969/stream` filled in and waits for you to click **Connect**. The connect screen lists the last five receivers you connected to under **Recent receivers**, so after a reload you can pick a custom or remote address instead of pasting it again. It never connects to one on its own.

The `--open` flag requires a loopback `--host` (localhost, 127.0.0.1, or ::1). The hosted UI reads the SSE stream without changing retained receiver data. A loopback-served viewer can clear a receiver and reset or close a scoped daemon session. Session data stays in memory for the duration of the server; nothing is sent to sentry.io unless a DSN is configured.

Chrome asks before a public site like local.sentry.dev can reach localhost. If the UI can't connect, allow **Local network access** when Chrome prompts. The UI shows an **Allow access** button while the permission is unanswered, and steps to turn it back on in site settings if you blocked it.

## Endpoints

| Method | Path                            | Description                                        |
|--------|---------------------------------|----------------------------------------------------|
| `POST` | `/stream`                       | Envelope ingest                                    |
| `POST` | `/api/{projectId}/envelope/`    | Sentry SDK ingest path                             |
| `POST` | `/stream/v1/traces`             | OTLP/HTTP traces (protobuf or JSON)                |
| `POST` | `/stream/v1/logs`               | OTLP/HTTP logs (protobuf or JSON)                  |
| `GET`  | `/stream`                       | Server-Sent Events feed of incoming envelopes      |
| `GET`  | `/health`                       | Liveness check (returns `OK`)                      |
| `GET`  | `/`                             | Redirects a browser to the hosted viewer           |

## Tail output

By default, incoming envelopes are pretty-printed to the terminal:

```
14:32:01 [ERROR]   [SERVER]  TypeError: x is not a function [app.ts:42:5] [handleRequest]
14:32:02 [TRACE]   [SERVER]  [http.server] GET /spans [200] [52ms] [4 spans] [trace:4c79f60c]
14:32:03 [INFO]    [SERVER]  User logged in [user_id=1234] [region=us]
14:32:04 [WARNING] [BROWSER] Cart is empty [page.tsx:24:19] [onClick]
```

Errors show their level, the exception type, message, and the newest stack frame from your app. Messages, such as `captureMessage` calls and Python `logging` records, show their level and text, plus the logger name when there is one. Transactions show the operation, duration, and span count, plus how many of those spans failed, such as `[3 spans, 1 failed]`. Logs show the severity level, message, and custom attributes. Attributes the SDK adds itself are hidden: `sentry.`, `http.`, `url.`, `db.`, `server.`, `code.`, `thread.`, `logger.`, and similar prefixes, the scope user (`user.id`, `user.email`, `user.name`, `user.username`, `user.ip_address`), Python's `asctime`, `request` and `server_time`, Rust's `os.name`, `os.version` and `parent_span_id`, and Ruby's `parameters`. Your own attributes, such as `user.plan`, still show. Add `--attributes` (`-a`) to list the hidden ones under each log line.

Events and logs use the same labels: a warning is `[WARNING]` whether the SDK sent `warning` or `warn`, and an event's logger shows as `[logger:name]`. A log's logger name is an SDK attribute, so it shows only with `-a`.

The source tag comes from the event's platform and runtime, so a Next.js or SvelteKit app shows `[BROWSER]` for client events and `[SERVER]` for server events. Logs and spans don't carry that, so they're tagged from the SDK name. Server-only SDKs such as Node, Bun, or Cloudflare always show `[SERVER]`. SDKs that run on both sides, such as Next.js, SvelteKit, Nuxt, Remix, or Astro, show `[BROWSER]` when the item has signs of the browser SDK (a `pageload`, `navigation`, `ui.*` or `resource.*` span, a browser instrumentation origin, `browser.*` attributes, or a session replay ID) and `[SERVER]` otherwise. A browser log sent while no replay is recording, or a custom browser span outside a pageload or navigation, has none of these, so it shows `[SERVER]`.

A session replay prints one line the first time the tail sees it, with its short ID, page, and the segment the tail first saw, such as `[REPLAY]  [BROWSER] replay 4d1c5b0e http://localhost:3000/ [from segment 0]`. The segments it sends every few seconds after that don't print anything, so they don't bury errors and logs; `local event list` lists every segment, and `--json` has a record for each one. A replay the tail first sees partway through prints without a page, since later segments only list the pages visited during them, which is often none.

Use `--filter` / `-f` to narrow the output to specific event types. The flag is
repeatable, so `-f error -f log` shows only errors and logs. The `error` filter
covers every event item, so it includes messages too.

SDKs that stream spans (JavaScript SDK 11 and later) send each span on its own. The tail groups them back into one line per segment, such as a request or a pageload, with the segment's duration and the number of other spans sent with it. Spans whose segment wasn't in the same batch, like web vitals sent after a pageload or children sent before their segment, print as one line named after the segment, such as `Pageload [+3 spans]`. A single such span prints in full with `[+1 span]`, so the counts still add up. Add `--attributes` (`-a`) to list every span with its attributes under the segment line; `--json` always gives one record per span.

Use `--quiet` to suppress tail output entirely if you only need the SSE stream.

## Agent tracing

`sentry local` shows rich output for AI agent spans when your SDK instruments with [OpenTelemetry semantic attributes](https://opentelemetry.io/docs/specs/semconv/gen-ai/):

```
14:32:01 [TRACE]   [SERVER]  [gen_ai] chat anthropic/claude-4-sonnet [1200ms] [5 spans]
14:32:02 [TRACE]   [SERVER]  [mcp] tools/call search_files [320ms]
14:32:03 [TRACE]   [SERVER]  [db] SELECT users [postgresql] [12ms]
14:32:04 [ERROR]   [SERVER]  RateLimitError: API quota exceeded [api_client.py:42]
```

GenAI operations show the model name, MCP tool calls show the tool being invoked, and database queries show the system and query summary. This works automatically when your Sentry SDK is configured with AI/LLM integrations.

To watch only agent activity, filter to the `ai` item type with `-f ai`, and add
`-f error` to keep errors alongside agent spans.

## JSON output

Use `--json` for machine-readable output, one JSON object per envelope item. When standard output is piped or redirected, each record is one line (NDJSON); on a terminal, records are pretty-printed. `--fields` keeps only the fields you list in each record, such as `--fields type,message,trace_id`. The older `-F json` (`--format json`) still works.

`local run` supports the same JSON, attribute, and filter options while it
starts your app and injects the receiver URL. For an agent-friendly stream
without SDK housekeeping envelopes, filter to `error`, `transaction`, `log`, and
`ai` items. Each JSON line looks like this:

```json
{"type":"transaction","timestamp":1700000001,"op":"gen_ai","label":"chat anthropic/claude-4-sonnet","duration_ms":1200,"span_count":5,"source":"server"}
{"type":"error","timestamp":1700000002,"level":"error","error_type":"RateLimitError","message":"API quota exceeded","source":"server"}
{"type":"log","timestamp":1700000003,"level":"info","message":"User logged in","attributes":{"user_id":1234},"source":"server"}
{"type":"message","timestamp":1700000004,"level":"warning","message":"Cart is empty","logger":"shop.cart","source":"server"}
```

This is useful for AI coding agents and automation tools that need to consume Sentry events programmatically.

Events with an exception type are `"type":"error"` records. Events without one,
such as `captureMessage` calls and Python `logging` records, are
`"type":"message"`. `-f error` returns both, so a script that keeps errors with
`jq 'select(.type=="error")'` should also keep `"message"` if it wants them.
An event whose payload is not JSON is a `"type":"invalid"` record with
`"level":"invalid"`, in this stream and in `event list`. `-f error` still shows
it, but `--verify` does not count it as an event from your app.

In JSON mode, event records are versioned JSON on standard output. Startup,
connection, and shutdown messages stay on standard error, so an agent can pipe
the evidence stream without parsing terminal status text. Records include
`schema_version`, `trace_id`, and, when supplied by the SDK, `event_id` and
`envelope_id` for exact correlation. Replay records (`replay_event` and
`replay_recording`) also carry `replay_id` and `segment_id`, since every
segment of a replay has the replay ID as its `event_id`. `timestamp` is always
epoch seconds, even when the SDK sends ISO 8601 strings. Strings never contain
ANSI color codes, so colored log output from tools like werkzeug or uvicorn
comes through as plain text. Transaction records add `failed_span_count` when any of their spans failed. Log records list only custom attributes, like the tail; add `-a` to also
get the attributes the SDK adds (except `sentry.*`). `level` is the value the
SDK sent, so logs use `warn` and events use `warning`.

In `local run --json`, the wrapped app's output doesn't reach the terminal,
leaving standard output exclusively for JSON records: each line the app
writes is a `log` record, with `log.iostream` in its `attributes` (see
[App output as logs](#app-output-as-logs)). With `--no-capture-output`, and
in a `--verify` run of one app, the app's output goes to standard error
instead.

## Agent-debugging fixture

The repository includes a small Hono server that produces a normal database
request, an agent/MCP trace, and an intentional failure. It sends only to the
local server unless you explicitly set `SENTRY_DSN`.

In one terminal, start the local receiver:

<!-- allow-commands: step of a multi-terminal fixture walkthrough -->
```bash
sentry local serve --json --attributes
```

In another, run the fixture with Spotlight pointed at that receiver:

```bash
SENTRY_SPOTLIGHT=http://localhost:8969/stream \
  pnpm --filter sentry run ts test/fixtures/local-agent-server.ts
```

Then exercise each telemetry shape:

```bash
curl http://127.0.0.1:3030/api/users/42
curl -X POST http://127.0.0.1:3030/api/agent/run \
  -H 'content-type: application/json' \
  -d '{"prompt":"Where is the rate limit configured?"}'
curl -i http://127.0.0.1:3030/api/broken
```

The final request intentionally returns HTTP 500. The fixture is for local
experimentation only; do not run it with production credentials.

## Daemon-owned sessions

Use `--session <name>` to capture into the shared loopback daemon and retain data
after your foreground command exits. Sessions keep up to 500 envelopes by default
(`--max-envelopes` accepts 1 to 50,000) for three hours after closing and
subsequent ingestion. Session commands start the daemon when it isn't running;
`sentry local daemon start` starts it ahead of time. The daemon exits on its own
30 seconds after it has no sessions, open or closed, so one started with
`sentry local daemon start` and given no session stops shortly after; the next
session command starts it again. Stopping or restarting the
daemon (`sentry local daemon restart`) clears all sessions. A running
`sentry local run --session` then warns that its session stopped capturing. Your
app keeps running, so restart the command to capture again.

The `sentry local run` examples above walk through a full session lifecycle:
capture, inspect sessions, events, and envelopes, then reset, close, and stop
the daemon. `sentry local serve --session worker` captures into a session the
same way without wrapping a command.

The **View events at** link that `run --session`, `serve --session`, and
`session create` or `view` print opens that session in the viewer, for
example
`https://local.sentry.dev/?url=http%3A%2F%2Flocalhost%3A8969%2Fstream&session=<id>`.
The link holds only the daemon address and the session ID, and `--open` opens
the same link. If the session is gone, the viewer says so and opens the first
session instead.

`sentry local session create <name> --json` returns the session's SDK ingest
URL and viewer stream URL. They carry no key: anything on your machine can
read or send to a session, but other websites can't. `--clientId <key>` makes retried
session creation idempotent.

A session name has letters, numbers, hyphens, underscores, and dots, such as
`my-app`, so it also works in `@local/my-app`. Without a name, `session create`
uses the directory's.

`local run --session <name>` joins the open session with that name, and
creates one only when none is open, so two runs at the same time capture into
the same session. `local serve --session <name>` joins the same way. A session
the runs created closes when the last of them exits, even one that was killed
or whose terminal closed. A session you made with `session create` stays open
until you close it. If the app can't start, the run drops the empty session it
created.

Once a session closes, the next run with that name creates a new one, so names
can repeat. Commands that read, such as `event list` and `session view`, use the
name's newest open session, or its newest session when none is open. When
several open sessions share the name, they use the newest and note the others
on stderr. `session close` and other commands that change a session refuse a
name that several open sessions share and list them, so pass the session ID
instead.

How an SDK reaches a session depends on its Spotlight support:

- **Node.js and Python** send to the session's URL,
  `http://localhost:8969/stream/<id>`, as is, so `local run --session` needs no
  setup.
- **PHP**: set the `spotlight` option to the session's URL. PHP adds `/stream`
  to it, which the session accepts.
- **Go, Rust, Elixir, and Ruby** send through a DSN. When you haven't set
  `SENTRY_DSN`, `local run --session` sets it to the session's DSN for:
  - Ruby, Go, and Rust apps that `local run` detects, such as a Rails `bin/dev`
  - `go`, `cargo`, `mix`, `iex`, `elixir`, `ruby`, `bundle`, `rails`, `rake`,
    `rackup`, `puma`, `sidekiq`, and `rspec`
  - `foreman`, `overmind`, and `bin/` scripts in a project with a `Gemfile`

  If a `.env` file also sets `SENTRY_DSN`, the run warns you: a dotenv loader
  that keeps existing variables will use the session DSN. The same goes for a
  `.env` or `env_file` of a process-compose file. For anything else,
  such as a compiled Go or Rust binary, take `dsn` from
  `sentry local session create <name> --json` and start the app with it as
  `SENTRY_DSN`, either on its own or under `local run --session <name>`, which
  joins that session. Node.js gets the placeholder DSN instead, and Python
  gets none, since both would send every event to the session twice.
- **Deno**: `@sentry/deno` doesn't read `SENTRY_DSN`, so pass it the `dsn`
  from `sentry local session view <name> --json`. An app that uses
  `npm:@sentry/node` reads `SENTRY_SPOTLIGHT` like Node.js.
- **OpenTelemetry exporters** send OTLP/HTTP to
  `http://localhost:8969/stream/<id>/v1/traces` and `/v1/logs`. `local run
  --session` sets `OTEL_EXPORTER_OTLP_ENDPOINT` to the app's own URL under the
  session, which exporters append those paths to, unless it is already set.

  Ruby uses only the host and port from `SENTRY_SPOTLIGHT` and posts to
  `/stream`, so the session path is lost. Set
  `config.spotlight = false` only if your app turns Spotlight on itself.

The daemon removes the `dsn` from each envelope header it captures into a
session, because that DSN only points back at the session.

### Restart a session's processes

In a session, `sentry local session restart <session>` stops every process of
a running `sentry local run --session`, each with every process its command
started, and starts their commands again with the same environment. Name
processes after the session, as in `sentry local session restart app api`, to
restart only those; the run and its other processes keep going. The session
keeps its name and its telemetry; `sentry local session reset` clears that.
The command returns once each restarted process runs; a process that exits
before then fails it, and `--timeout` gives up with exit code 124.
`sentry local session view <session>` lists the processes of the session's
runs, with each one's state, PID, and restarts.

The restart goes from the command to the daemon, which passes it to the run
over the run's own session stream, so nothing else listens for it. A daemon
started by an older CLI can't take it: the run warns that
`local session restart` can't reach it until you restart the daemon.

### Traces

The tail shows one line per transaction or segment, so it can't show which span
in a request was slow or failed. `sentry local trace list <session>` lists the
session's traces with their root, duration, span count, failed spans, and
errors. `sentry local trace view <session> <trace-id>` draws one trace as a span
tree across every process that sent to the session, with durations, failed spans
marked, and the trace's errors and logs under the span they happened in:

```
─── Span Tree ───

└─ http.server — POST /v1/threads  (6.20s)  8002758da5ed40ea
   └─ http.client — POST daemon/start  (6.06s)  36b5c2b3887541ca
      └─ function — daemon: start  (6.06s)  e8e19b566e8b4fbe
         ├─ subprocess — git fetch  (6.02s)  ✗ internal_error  2745346cfaf64554
         │  └─ ! error — GitError: git fetch exited with 128  2269c34a19bb4855939ee38d8124d1d1
         ├─ log warn — fetch failed, continuing with stale refs
         ├─ subprocess — git worktree  (13ms)  5355ee5cde9945ff
         └─ gen_ai.invoke_agent — invoke_agent  (583ms)  31e1c0b858434bc2
```

A trace ID can be the 8-character `[trace:…]` tag from the tail. A span is
failed when its status is anything but `ok`, `unset`, `cancelled`, or `unknown`.
Add `--json` for the tree as data.

### Logs

`sentry local event list` shows a batch of logs as one row, titled with its
most severe log. `sentry local log list <session>` lists each log instead,
oldest first, from every process that sent to the session, with or without a
trace. It shows the newest 100; `--limit <n>` changes that. `--level warn`
keeps the logs at that level or more severe.

Name processes after the session, as in `sentry local log list app api web`, to
list only the logs that those processes of a `sentry local run --session` sent.
A process goes by its `--app` name or its position, and its logs are those of
its SDK and, with `--capture-output`, the lines it printed. Quote a session name
that has spaces. When the listed logs come from more than one process, the table
shows a `PROCESS` column, and `--json` gives each log its `process`. An app you
start yourself has no process name, and neither has one whose SDK sends to a
hard-coded URL.

`sentry local event list` takes `--type error` (repeatable) to keep one kind
of event, and it and `sentry local trace list` take `--limit <n>` to keep the
newest N. Both also take process names after the session, as `log list` does:
`sentry local event list app api` lists the events `api` sent, and
`sentry local trace list app api` the traces it took part in, whole. The
event table shows a `PROCESS` column when the events come from more than one, and
`--json` gives each event its `process` and each trace its `processes`.

`sentry local session list`, `sentry local event list`,
`sentry local trace list`, `sentry local log list`, and
`sentry local envelope list` print tables; add `--json` for the full records.
The event table shows each event ID cut to the shortest unique prefix of at
least 8 characters, and `sentry local event view` accepts that prefix. Prefixes
are unique in any case; IDs that differ only in case show in full. A prefix
that matches more than one event fails and lists the matching IDs. A bare replay
ID opens the replay's first segment; add `:<segment_id>` for another one.

`sentry local event view` draws an error or message like the hosted
`sentry event view`: its details, request, full stack trace with source lines,
breadcrumbs, and tags. Any other event, such as a transaction or a log batch,
shows its summary and then each item the way the tail prints it, so a log batch
lists every log, not only the most severe one. When the event has a trace, the
command ends with the `local trace view` command that shows it. `--json` still
returns the decoded envelope.

### Query a session with `@local`

`sentry trace list`, `trace view`, `trace logs`, `span list`, `span view`,
`log list`, `log view`, `log tail`, `issue list`, `issue view`, `issue events`,
`event view`, `event list`, and `explore` read a session when the organization
is `@local`, with no login:

<!-- allow-commands: shows @local across commands, not local usage -->
```bash
sentry log list @local/web -q "severity:error"
sentry span list @local/web -q "op:db duration:>100ms"
sentry trace view @local/<trace-id>
sentry log tail @local/
sentry issue list @local/web
sentry issue view @local/<issue-id>
sentry explore @local/web -F id -F title -F timestamp
sentry event view @local/<event-id>
```

The project is a session name or ID. With no project, as in `@local/`, a list
reads the newest open session, or the sessions that `project:` filters in `-q`
name. A trace, log, issue, or event ID with no session, as in
`@local/<trace-id>`, is looked up in every session. SDKs send no log ID, so Sentry Local gives each log one.

`-q "process:api"` keeps what process `api` of a
`sentry local run --session` sent.

These commands send no stored or environment token to Sentry Local: they send a
fixed placeholder token, and no `SENTRY_CUSTOM_HEADERS`. `-q` supports filters,
negation, lists, `has:`, comparisons on numbers, durations, and dates, `AND`,
`OR` between values of one key, and free text, but not aggregates, regular
expressions, or, except on issues, `is:`. List log severities and error levels, as in
`severity:[warn,error,fatal]`: `severity:>=warn` fails. `explore` reads
the errors, spans, and logs datasets, and needs a plain `--field` for each column, because its default ones count events.

`--web` opens the session that has the item in the Sentry Local viewer. Every other command, such
as `issue resolve` or `issue explain`, fails on `@local` with an error that names
the ones above.

#### Issues

Sentry Local groups the errors and messages of a session itself, so its issues
can differ from the ones Sentry makes of the same events. It groups by the first
of these that an event has:

1. The `fingerprint` the SDK sent. `{{ default }}` in it stands for the grouping
   below.
2. The exception types, and the module or file and the function of each in-app
   frame. Line numbers don't count, so an edit keeps the issue. Without in-app
   frames, all frames count; without frames, the exception message does.
3. The message template, or the message without its numbers, IDs, and URLs.

An issue's ID, as in `@local/123456789012`, stays the same while the session
exists. `@local/@latest` and `@local/@most_frequent` select an issue of the
newest open session. Event counts and first and last seen cover only the events
the session still holds. Every issue is unresolved: `is:unresolved` matches them
all, and other `is:` values fail. `--sort` takes `date`, `new`, and `freq`.
