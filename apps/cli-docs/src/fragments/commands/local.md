

`sentry local` shows your app's errors, traces, and logs on your own machine while you develop. You don't need a Sentry account or a DSN.

## Get started

Put `sentry local run --` in front of the command that starts your app, as in `sentry local run -- npm run dev`. Your app starts as usual, and its errors, traces, and logs show in the terminal. Add `--open` to see them in the browser instead.

With no command, `sentry local run` starts the processes in your [`process-compose.yaml`](#use-a-process-compose-file), or else looks for your project's dev command: a `package.json` script (`dev`, `develop`, `serve`, `start:dev`, or `start`), or the usual one for Laravel, Rails, Django, FastAPI, Flask, Rack, Rust, Go, Docker Compose, or a `Makefile` with a target such as `dev` or `start`. A bare `sentry local` does the same, and only listens for events when it finds none.

A Docker Compose file that only starts things like databases doesn't count, because none of its services builds or mounts your code. If one of them is your app, run `sentry local run -- docker compose up`. To start them next to your app, see [Use Docker Compose](#use-docker-compose).

Your events stay on your machine, unless your code or environment sets a DSN: then they also go to Sentry as usual. A `SENTRY_DSN` in a `.env` file isn't used. To send to Sentry too, start your app with `SENTRY_DSN=<your DSN> sentry local run -- npm run dev`.

If nothing shows up, check [SDK setup](#sdk-setup), then run your app with [`--verify`](#check-your-setup).

## SDK setup

Your app needs a Sentry SDK, or [OpenTelemetry](#opentelemetry). `sentry local run` tells it where to send events through the `SENTRY_DSN` and `SENTRY_SPOTLIGHT` environment variables. What else you need depends on the SDK:

| Your app | What to do |
|----------|------------|
| Node.js | Nothing |
| Python | Nothing for [most projects](#python) |
| Ruby | Nothing |
| PHP | Nothing, unless [your app has its own DSN](#php) |
| Go, Rust, Elixir | Nothing. If your code or environment sets a DSN, remove it while you develop |
| Deno (`@sentry/deno`) | Pass `dsn: Deno.env.get("SENTRY_DSN")` to `Sentry.init` |
| Browser (Next.js, Vite, and others) | Pass the URL in your [client config](#browser-apps) |
| Cloudflare Workers | Set [`tunnel`](#cloudflare-workers) |
| OpenTelemetry, no Sentry SDK | Nothing if it [exports over HTTP](#opentelemetry) |

### Python

You see every trace when the folder you start the app from has a `pyproject.toml` or `requirements.txt`, and no project file for another language, such as `package.json`. Anywhere else, or if your code or environment sets a DSN, set `traces_sample_rate=1.0` while you develop.

If a `.env` file in such a folder has a DSN, `sentry local run` sets `SENTRY_DSN` to an empty value. An app that uses `pydantic-settings` may then send to Sentry too, or fail to start. Remove the DSN from the `.env` file while you develop.

Start apps in other languages from their own folder, so they get a DSN.

### PHP

If your code or environment sets a DSN, add the `spotlight` option to `\Sentry\init()`. It needs `sentry-php` 4.11 or later:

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

### Browser apps

Browser code can't read `SENTRY_SPOTLIGHT`, so `sentry local run` also sets it with your framework's public prefix, such as `NEXT_PUBLIC_SENTRY_SPOTLIGHT` or `VITE_SENTRY_SPOTLIGHT`. Use it in your client config:

```ts
// Next.js: instrumentation-client.ts
const localUrl = process.env.NEXT_PUBLIC_SENTRY_SPOTLIGHT;
// Vite: const localUrl = import.meta.env.VITE_SENTRY_SPOTLIGHT;

Sentry.init({
  // The SDK needs a DSN for replays and for traces that reach your server.
  dsn: localUrl ? "https://local@localhost/0" : "...",
  tunnel: localUrl,
  // Only if your API runs on another origin, such as another port
  tracePropagationTargets: ["http://localhost:8000"],
});
```

While `sentry local run` is active, browser events then go only to your machine. If your API runs on another origin, its CORS settings must allow the `sentry-trace` and `baggage` headers.

This works from any origin, such as `https://myapp.local`. Only code that sends to a fixed `http://localhost:8969`, such as `spotlightBrowserIntegration()` without a `sidecarUrl`, gets a 403 from a page that isn't on `localhost`. Pass it `sidecarUrl: localUrl`, or allow the origin: `sentry local run -A https://myapp.local -- npm run dev`.

### Cloudflare Workers

```ts
export default Sentry.withSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN ?? (env.SENTRY_SPOTLIGHT ? "https://local@localhost/0" : undefined),
    tunnel: env.SENTRY_SPOTLIGHT,
    spotlight: false, // avoids a second copy of each event
  }),
  app,
);
```

`sentry local run -- wrangler dev` passes the variable to your Worker. While it runs, Worker events go only to your machine.

### OpenTelemetry

An app that uses OpenTelemetry can send its traces and logs here without a Sentry SDK. `sentry local run` sets the endpoint for it. Metrics and gRPC don't work, so if your exporter picks gRPC in code, switch it to HTTP.

To start the app yourself, such as from an IDE, run `sentry local serve`. It also listens on port 4318, where OpenTelemetry sends by default over HTTP. If something else uses that port, such as an OpenTelemetry Collector, the output shows the URL to set as `OTEL_EXPORTER_OTLP_ENDPOINT` instead. If you run a collector too, start it first.

If your app uses both a Sentry SDK and OpenTelemetry and you see each span twice, turn tracing off in one of them, for example by leaving out `tracesSampleRate`.

### Environment variables

`sentry local run` sets these for your app:

| Variable | Value |
|----------|-------|
| `SENTRY_SPOTLIGHT` | The URL to send events to |
| `<PREFIX>SENTRY_SPOTLIGHT` | The URL for browser code. Prefixes: `PUBLIC_`, `NEXT_PUBLIC_`, `VITE_`, `NUXT_PUBLIC_`, `REACT_APP_`, `VUE_APP_`, `GATSBY_` |
| `SENTRY_TRACES_SAMPLE_RATE` | `1`, unless you set it |
| `SENTRY_RELEASE` | `sentry-cli-local`, unless you set it |
| `SENTRY_DSN` | A DSN that sends to `sentry local`, unless you set one in the environment or use `http_proxy`. It replaces one in a `.env` file. [Python projects](#python) get none |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | The URL for OpenTelemetry, unless you set it |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf`, unless you set it or the endpoint |

### Check your setup

`sentry local run --verify -- <command>` starts your app, waits for its first event, and stops it. It exits 0 when an event arrives and fails when none does within 30 seconds. Change the limit with `--timeout <seconds>`.

Most apps send nothing until someone opens their page or sends a request. If yours is quiet for a few seconds, `--verify` visits the first local URL it prints, or the port that a Docker Compose service publishes. It sends one plain request, and if a web page answers, it opens your browser too. In CI, for a coding agent, or without a browser it can't run browser code, so open the page of a browser app yourself. It prints no URL? Send it a request while `--verify` waits.

With [several apps](#run-several-apps), `--verify` waits for a trace that crosses two of them, such as a browser request and the API call it made. If none arrives, the error says what's missing.

With [Docker Compose](#use-docker-compose), `--verify` waits for an event from each service whose code or environment mentions Sentry or OpenTelemetry, and names the ones it skips. To check only some services, name them: `sentry local run --verify -- docker compose up web api`.

## App output as logs

Each line your app prints also becomes a log, so you can read it next to your errors and traces. Lines from standard output are `info` logs, and lines from standard error are `error` logs. Your terminal still shows the output.

- **Your app already sends its logs to Sentry?** `sentry local run` notices and stops recording the output, so only the first few lines show twice. From then on, output that your app prints but doesn't log shows only in the terminal.
- **Your app crashed?** If it exits with a failure and its SDK sent no error for that, `sentry local run` records one, such as `web exited with code 1: Error: Cannot reach the database`, with the last 50 lines it printed. It doesn't when you stop the app.
- **Your app prints a lot?** No line is lost, but older events make room for new ones. Keep more with `--max-envelopes 5000` (the default is 500).
- **Prompts or colors look wrong?** The app no longer writes straight to your terminal. Pass `--no-capture-output` to give it the terminal back and record only what the SDK sends, so no crashes either.

## Run several apps

Give each app a name and a command: `sentry local run --app web='npm run dev' --app api='python manage.py runserver'`. They start together, and each line in the terminal starts with the app's name. When one app exits, the others stop too.

An app runs in the folder with its name, if there is one: `web` runs in `web/`. For any other folder, add `--app-cwd`, as in `--app api='npm run dev' --app-cwd api=services/api`. For a command that has to run in the current folder although there is a `web/`, add `@root` to the name: `--app web@root='node web/server.js'`. A bare `--app @root='npm run dev'` gets the current folder's name.

If each app has its own folder and nothing at the top starts them all, run `sentry local run` there. It looks for apps in your top-level folders, `apps/`, and `services/`, and prints a command like the one above, with your Docker Compose file if it starts their databases. In a terminal, it also offers to write the apps to a `process-compose.yaml`, which the next `sentry local run` starts. It starts nothing now, so check the commands first, for example for two apps on the same port.

### Use a process-compose file

If your project has a `process-compose.yaml`, `sentry local run` starts its processes in the order the file sets. You don't need to install [process-compose](https://f1bonacc1.github.io/process-compose/). The run ends when all of them have exited, unless the file says otherwise.

Crashed processes aren't restarted. If the file uses something `sentry local run` can't do, it tells you and, when that changes what starts, stops. To start without the file, pass a command after `--` or use `--app`.

### Use Docker Compose

`sentry local run -- docker compose up` sends events from every service, with no change to your Compose files. The services are named in your events, so `sentry log list @local/<session> -q process:web` shows only what `web` sent.

To start containers next to your apps, such as their databases, add them with `--app`, as in `sentry local run --app web='npm run dev' --app containers='docker compose up'`. They send their events too, and stop with the run.

The apps don't wait for the containers. If yours needs its database at startup, set the order in a [`process-compose.yaml`](#use-a-process-compose-file):

```yaml
processes:
  containers:
    command: docker compose up
    readiness_probe:
      period_seconds: 2
      failure_threshold: 60
      exec:
        command: docker compose exec -T db pg_isready
  web:
    command: npm run dev
    depends_on:
      containers:
        condition: process_healthy
```

A service keeps a DSN that you set in the Compose file itself. One that comes from a `.env` file isn't used, as with other apps.

If nothing arrives:

- **Your `--app` or process-compose command does more than run `docker compose`?** Give it only that, as in `docker compose -f dev.yml up`, without quotes, variables, or `&&`.
- **You use `docker compose up -d`?** Run `sentry local run --detach -- docker compose up` instead.
- **You're on Linux with a firewall such as `ufw`?** Allow Docker's networks to reach your machine at `172.17.0.1`.
- **Your service is only on an `internal` network?** It can't reach your machine, so add it to another network while you develop.
- **Your Docker Compose is older than 2.35?** Update it.
- **You use rootless Docker or Podman on Linux?** This doesn't work yet. The output says so.

Browser code that's bundled while an image builds doesn't get the URL. Build it when the container starts, as a dev server does.

## Run in the background

`sentry local run --detach` (`-d`) starts your app and gives you the prompt back. `sentry local run --wait` (`-w`) does the same once your app is ready, so a script or coding agent knows when to go on. The app runs in a [session](#sessions), named after the directory:

- **See its output**: `sentry local tail <name>`. It shows what your app printed and sent so far, then follows it. Add `--once` to stop after what it has.
- **See what runs**: `sentry local session view <name>`.
- **Stop it**: `sentry local session close <name>`.

An app is ready when its `readiness_probe` in the [process-compose file](#use-a-process-compose-file) passes, or when it has exited with success, as a migration does. Without a probe, it's ready as soon as it runs, so `--wait` can miss a crash right after the start.

`--wait` fails when an app fails before it's ready. Add `--timeout <seconds>` to stop waiting after that long, with exit code 124. The app keeps running.

If the run itself gets killed, as with `kill -9`, your apps keep running. `sentry local session close` then tells you how to stop them. On Windows it can't find them, so stop them yourself.

## Stop after a set time

`sentry local run --timeout <seconds> -- <command>` stops your app after that many seconds and exits 124.

## Browser UI

Add `--open` to `sentry local run` or `sentry local serve`, or open the **View events at** link they print. The viewer at [local.sentry.dev](https://local.sentry.dev) reads events straight from your machine.

If it can't connect, allow **Local network access** when Chrome asks.

## Terminal output

```
14:32:01 [ERROR]   [SERVER]  TypeError: x is not a function [app.ts:42:5] [handleRequest]
14:32:02 [TRACE]   [SERVER]  [http.server] GET /spans [200] [52ms] [4 spans] [trace:4c79f60c]
14:32:03 [INFO]    [SERVER]  User logged in [user_id=1234] [region=us]
14:32:04 [TRACE]   [SERVER]  [gen_ai] chat anthropic/claude-4-sonnet [1200ms] [5 spans]
```

- `-f error -f log` shows only those types. The types are `error`, `transaction`, `log`, and `ai` (AI agent, model, and tool calls).
- `-a` also shows the attributes the SDK adds.
- `sentry local serve --quiet` hides events, for when you only use the browser.

## JSON output

Add `--json` to get JSON records on standard output, for scripts and coding agents. When piped, each record is one line. Status messages go to standard error.

```json
{"type":"error","timestamp":1700000002,"level":"error","error_type":"RateLimitError","message":"API quota exceeded","source":"server"}
{"type":"log","timestamp":1700000003,"level":"info","message":"User logged in","attributes":{"user_id":1234},"source":"server"}
```

- Errors without an exception, such as `captureMessage` calls, have the type `message`. `-f error` returns both.
- `--fields type,message,trace_id` keeps only those fields.
- With `sentry local run --json`, your app's output is part of the stream instead of the terminal: each line is a `log` record with `log.iostream` (`stdout` or `stderr`) in its `attributes`. Once your app sends its own logs, output that it doesn't log shows nowhere. Pass `--no-capture-output` to send all of the app's output to standard error instead.

## Sessions

`sentry local run` and `sentry local serve` keep your events in a session for three hours after they stop. It's named after the directory you start them in. Choose another name with `--session`, as in `sentry local run --session web -- npm run dev`. You can then look at them from any terminal, even after your app exits:

| Command | What it shows |
|---------|---------------|
| `sentry local session list` | Your sessions |
| `sentry local tail web` | Everything `sentry local run` showed, then what's new. `-f error` keeps only errors |
| `sentry issue list @local/web` | Errors and messages, grouped into issues |
| `sentry issue view @local/<issue-id>` | One issue, with its latest stack trace |
| `sentry event view @local/<event-id>` | One error, message, or transaction |
| `sentry trace list @local/web` | Transactions, with their trace and duration |
| `sentry trace view @local/<trace-id>` | One trace as a tree of spans, with its errors |
| `sentry trace logs @local/<trace-id>` | The logs of one trace |
| `sentry log list @local/web` | Log lines. `-q "severity:[warn,error,fatal]"` hides less severe ones |
| `sentry local envelope list web` | Everything the SDKs sent, such as replays and check-ins. `sentry local envelope view web <id>` shows one as raw data |

You can leave out `--session` and put the name first: `sentry local run web -- npm run dev`, or before `--app`. The word is part of the command instead when no `--` follows, as in `sentry local run npm start`, when an option comes after `--`, as in `sentry local run serve -- --port 3000`, or when it isn't a plain name, as in `sentry local run ./dev.sh -- build`.

`web` in `@local/web` is the session. [Query a session with `@local`](#query-a-session-with-local) has more commands and filters.

To see only one of your apps, filter by its name, as in `sentry log list @local/web -q "process:api"`. This works for `issue list`, `trace list`, and `log list`.

Add `--json` to any of them. With the session in front, as in `@local/web/4c79f60c`, you can shorten a trace, error, or message ID to its first 8 characters.

Runs that use the same name at the same time share a session, so you can start services in separate terminals and still see their traces together. In different directories, give them the same `--session`.

Commands such as `sentry local tail` can't read the session of a command that uses `--host 0.0.0.0` or `--allowed-origin`, and its events are gone when that command stops.

With `sentry local serve --host 0.0.0.0`, anyone who can reach your machine on that port can read the captured events. `sentry local run --host 0.0.0.0` only takes events from other machines.

Without a name, `session create` uses the directory's. A session's name also works
in `@local/my-app`.

- **Restart your app** without losing events: `sentry local session restart web`. Name an app after the session to restart only that one.
- **Clear events**: `sentry local session reset web`.
- **Start an app without `sentry local run`**: `sentry local session create web --json` prints a `dsn`. Give it to the app as `SENTRY_DSN`.
- **How long events stay**: three hours after the session closes. A session keeps its latest 500 envelopes (an envelope is one batch of data from an SDK); `--max-envelopes` changes that.

A background process, the daemon, holds the sessions. It starts and stops on its own, so you rarely need `sentry local daemon start`. `sentry local daemon stop` and `sentry local daemon restart` delete all sessions.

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
`sentry local run` sent.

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

## Port already in use

`sentry local` listens on port 8969, and picks a free port if another program holds it. The output shows which one. A port you chose with `--port` stops with an error instead.

If that program is another Sentry Local or Spotlight server, such as `sentry local serve --host 0.0.0.0` in a container, `sentry local run` also sends your app's events there, next to those of your other services. They stay in your session too. With `--session <name>`, they go only to the session.

Events sent to `http://localhost:8969/stream` go to the newest open session, so an app that you start yourself can always use that URL. `sentry local run` gives your app a URL of its own.
