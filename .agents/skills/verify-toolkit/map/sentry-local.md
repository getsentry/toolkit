# Sentry Local

How `sentry local` captures an app's Sentry telemetry with no account: `run
--verify` reports whether the app's SDK sends events, a `--session` run keeps
its events queryable after the app exits, and stopping the daemon ends every session. The goals are in
`design/sentry-local.md`.

## Claims

- `verify-receives` `sentry local run --verify` exits 0 once the wrapped app sends an event. Proof: `drive`.
- `verify-no-event` `sentry local run --verify` exits 64 with `Process exited before sending any events` when the app exits without sending one. Proof: `drive`.
- `verify-session-trace` `sentry local run --session <name> --verify` exits 0 only once a trace in the session has a segment whose parent span another segment sent, and stops the app; separate traces fail with what arrived instead. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/run.test.ts -t "and --verify"`.
- `verify-commands-trace` `sentry local run --verify -- '<command>' '<command>'` starts both commands, exits 0 once one continues the other's trace and stops both, and fails with what arrived when the traces never cross, including when the session it joins already held a crossing trace from an earlier run; a run whose first command exits stops the rest with that exit code. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/run.test.ts -t "several commands"`.
- `otlp-ingest` OpenTelemetry exporters' OTLP/HTTP traces and logs, in protobuf or JSON, posted to `/v1/traces` and `/v1/logs` under a session URL or `/stream`, become Sentry span and log items in the session's traces and logs; other content types get 415, and the conversion matches Relay's test snapshots. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/otlp.test.ts`.
- `otlp-port` `sentry local serve` also takes OTLP/HTTP traces and logs on port 4318 into its session when that port is free, with the same Host and Origin checks, and starts without it when something holds it. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/otlp-port.test.ts`.
- `default-session` `sentry local run` and `local serve` without `--session` capture into the open session named after the directory, and hold the session themselves, until they stop, with a non-loopback `--host`, `--allowed-origin`, a single-command `--verify`, or when no daemon can start. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/command-session.test.ts`.
- `session-listener` `sentry local serve --host 0.0.0.0` takes events and serves the session's stream and `@local` API to other machines, `sentry local run --host 0.0.0.0` only takes events, and neither serves the control API or the session list. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/session-listener.test.ts`.
- `page-origins` A browser page of any origin can send events to a URL with the session's ID, such as the ones `sentry local run` gives its app, but can't read events there, and gets 403 at `/stream`, `/api/<project>/envelope/` and URLs with the session's name. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/control-plane.test.ts test/commands/local/session-listener.test.ts`.
- `other-server-copy` `sentry local run` without `--session` next to a receiver on port 8969 captures into its session and also sends a copy of what its apps' SDKs send to that receiver; an app never waits for the copy. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/app-port.test.ts test/commands/local/command-session.test.ts`.
- `unscoped-ingest` What an SDK sends to the daemon's `/stream` or `/api/<project>/envelope/` without a session goes to the newest open one, and gets 404 when none is open. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/control-plane.test.ts -t "without a session"`.
- `process-filter` `-q process:<name>` on `@local` keeps only the spans, logs, and errors that the named process of a `local run --session` sent, from its SDK or its captured output. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/sentry-api.test.ts -t "finds spans, logs, and errors by the process that sent them"`.
- `app-folder` An `--app` runs in its `--app-cwd`, or else in the folder with its name, or else in the run's directory, with `--detach` too. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/run.test.ts -t app-cwd` and `pnpm --filter sentry exec vitest run test/e2e/local.test.ts -t "own folder"`.
- `suggested-apps` `sentry local run` in a project with apps only in its folders starts nothing, and its error has an `--app` command that starts them when pasted. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/suggested-apps.test.ts test/commands/local/run.test.ts`.
- `compose-without-app` `sentry local run` doesn't start a Docker Compose file whose services neither build nor mount the project's code; it goes on to the Makefile, and else its error names the services. Proof: `test` with `pnpm --filter sentry exec vitest run test/lib/dev-script.test.ts test/commands/local/run.test.ts`.
- `write-process-compose` After a yes in a terminal, `sentry local run` writes the apps it suggests to a new `process-compose.yaml` that it can read back, and starts none. It never asks in CI, for an agent, or with `--json`. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/run.test.ts test/commands/local/process-compose.test.ts`.
- `bare-local-runs-dev` A bare `sentry local` in a project with a dev command runs it as `sentry local run` would, and serves when none is detected or with `--quiet`; `sentry local serve` always serves. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/default-command.test.ts`.
- `process-compose` `sentry local run` with no command starts each process of a `process-compose.yaml` in its own directory and env, once its `depends_on` is met, stops one whose `readiness_probe` keeps failing, keeps going until all have exited, and fails on a field that decides what starts and isn't supported, such as `replicas`. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/process-compose.test.ts test/commands/local/process-dependencies.test.ts test/commands/local/readiness-probe.test.ts` and `pnpm --filter sentry exec vitest run test/commands/local/run.test.ts -t "process-compose file"`.
- `docker-compose` `sentry local run -- docker compose up` receives events from each service with no change to the Compose files, `-q process:<service>` finds them, and the port that containers use refuses everything but event uploads. Needs Docker on Linux. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/docker-compose.test.ts test/commands/local/app-port.test.ts` and `pnpm --filter sentry exec vitest run test/e2e/local.test.ts -t "docker compose"`.
- `compose-next-to-apps` `sentry local run --app web='<command>' --app containers='docker compose up'`, or a process-compose file with that command, receives events from each service, and gives the containers time to stop with the run. A run that finds only apps in folders suggests it for a Compose file with no app in it. Needs Docker on Linux. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/docker-compose.test.ts test/commands/local/suggested-apps.test.ts` and `pnpm --filter sentry exec vitest run test/e2e/local.test.ts -t "docker compose given with --app"`.
- `verify-compose-services` `sentry local run --verify -- docker compose up` passes once each started service whose code mentions Sentry has sent an event, names the ones it didn't wait for, and says on a timeout which ones sent nothing. Needs Docker on Linux. Proof: `test` with `pnpm --filter sentry exec vitest run test/lib/compose-service.test.ts test/commands/local/verify-services.test.ts test/commands/local/docker-compose.test.ts` and `pnpm --filter sentry exec vitest run test/e2e/local.test.ts -t "docker compose"`.
- `verify-visits-page` `sentry local run --verify` visits the first local URL that a quiet app prints, or a Compose service's published port, once, with one plain request, and on a terminal also in the browser when a web page answers. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/page-visit.test.ts` and `pnpm --filter sentry exec vitest run test/commands/local/run.test.ts -t "visits the page"`.
- `session-restart` `sentry local session restart <session> [<process>...]` restarts every process of a `local run --session`, or only the named ones, without ending the run or clearing the session, waits past the old exit of a process that already exited, and a restarted process that exits leaves the run going. Proof: `test` with `pnpm --filter sentry exec vitest run test/commands/local/session-processes.test.ts` and `pnpm --filter sentry exec vitest run test/commands/local/run.test.ts -t "named processes"`.
- `run-detach` `sentry local run --detach` returns once its processes run in the background and `--wait` once each is ready; closing the session or stopping the daemon stops them, and `--timeout` ends only the wait. Proof: `test` with `pnpm --filter sentry exec vitest run test/e2e/local.test.ts -t "run --detach and --wait"`.
- `killed-run` When a background run is killed, `sentry local session close` prints the PID of each app that still runs and how to stop it, and a new `--detach` or `--wait` in that session is refused. Not on Windows, where the app isn't found. Proof: `test` with `pnpm --filter sentry exec vitest run test/e2e/local.test.ts -t "killed"`.
- `session-retained` An error that an app sent under `local run --session <name>` stays listed by `event explore @local/<name>`, with its event ID and title, after the app exits. Proof: `drive`.
- `missing-session-exit` A `local envelope list` or `@local` query for a session that does not exist exits 23, names the session, and suggests `sentry local session list`, with and without `--json`. Proof: `drive`.
- `stop-clears` After `local daemon stop`, a new daemon has none of the old sessions. Proof: `drive`.
- `local-organization` `trace list|view|logs`, `span list|view`, `log list|view`, `event view`, and `event|span|log explore` read captured telemetry through the organization `@local` with no login, a trace, log, issue, or event ID without a session is found in any session, and `local/<project>` is a real organization that needs one. Proof: `test` with `pnpm --filter sentry exec vitest run test/e2e/local.test.ts -t "@local reads"`.
- `local-issues` `issue list|view|events` on `@local` group the errors an app throws into issues, with their event counts and an `@local/<id>` that opens each one, and say that the grouping can differ from Sentry's. Proof: `test` with `pnpm --filter sentry exec vitest run test/e2e/local.test.ts -t "@local groups"`.
- `local-refused` Another command given `@local`, such as `issue resolve`, fails with an error that names the commands that read it, and neither it nor `event view` of a missing event sends a request to Sentry. Proof: `test` with `pnpm --filter sentry exec vitest run test/e2e/local.test.ts -t "@local never"`.

## How to get to it

- `sentry local run -- <command>` and `sentry local serve` in a terminal, here from CLI source through `sentry-offline.mjs` and `local-session.mjs`.
- `--verify` and `--session <name>` on `local run`, and its short form
  `local run <name> -- <command>`.
- `sentry local session|envelope` commands and `sentry local daemon start|status|stop`.
- Regular commands such as `sentry event explore` and `sentry log list` on `@local/<session>`.
- The browser viewer at <https://local.sentry.dev/>; this map does not drive it.

## Driving it with local-session.mjs

Preconditions:

- Launch from `../SKILL.md` passes, and `$VERIFY_RUN` is set.
- The wrapped app is `scripts/local-app.mjs`. It sends one error, `verify-toolkit local error`, through the real Sentry Node SDK and prints `SDK_EVENT:<event id>` to stderr; `--none` sends nothing.

- **`verify-receives`: verify an app that sends.** Run `node .agents/skills/verify-toolkit/scripts/sentry-offline.mjs --out "$VERIFY_RUN/local-verify" -- local run --verify -- node "$PWD/.agents/skills/verify-toolkit/scripts/local-app.mjs"`. It prints `exit 0`. `stderr.txt` contains `SDK_EVENT:` and `Setup verified`.
- **`verify-no-event`: verify an app that sends nothing.** Run `node .agents/skills/verify-toolkit/scripts/sentry-offline.mjs --out "$VERIFY_RUN/local-verify-none" -- local run --verify -- node "$PWD/.agents/skills/verify-toolkit/scripts/local-app.mjs" --none`. It prints `exit 64`. `stderr.txt` contains `Process exited before sending any events`.
- **`session-retained`, `missing-session-exit`: capture a session and query it.** Run:

  ```bash
  node .agents/skills/verify-toolkit/scripts/local-session.mjs --out "$VERIFY_RUN/local-session" \
    --step 'local run --session web --port {port} -- {node} {app}' \
    --step 'event explore @local/web -F id -F title -F timestamp --json' \
    --step 'log list @local/nosuch --json' \
    --step 'local envelope list nosuch'
  ```

  It prints `exit 0` for steps 1 and 2, `exit 23` for steps 3 and 4, and `teardown: sentry local daemon stop: exit 0`. Run `node .agents/skills/verify-toolkit/scripts/check-results.mjs local "$VERIFY_RUN/local-session"`. It prints `PASS` for `session-retained`. For `missing-session-exit`, `stderr.txt` in `step-3` and `step-4` names the session `nosuch` as `not found.` and suggests `sentry local session list`.

- **`stop-clears`: stop the daemon and start a new one.** Run:

  ```bash
  node .agents/skills/verify-toolkit/scripts/local-session.mjs --out "$VERIFY_RUN/local-stop" \
    --step 'local run --session web --port {port} -- {node} {app}' \
    --step 'local daemon stop --json' \
    --step 'local daemon start --port {port} --json' \
    --step 'local envelope list web --json'
  ```

  Step 2's `stdout.txt` has `"stopped": true`, and step 4 prints `exit 23` with `Local session "web" not found.` in its `stderr.txt`.

## Gotchas

- The CLI runs with `packages/cli` as its working directory, so a command that `sentry-offline.mjs` wraps needs an absolute path. `local-session.mjs` replaces `{app}`, `{node}`, and `{port}` in each step for you; it splits each step on spaces.
- `{port}` is a free port that the script picks, so the run never meets a daemon already on 8969. Keep `--port {port}` on the step that starts the daemon. A query with no daemon running starts one on 8969, so after `local daemon stop`, start the next daemon with `local daemon start --port {port}`.
- `--verify` uses port 8969 when it is free and a free port when it is busy, so it needs no `--port`.

## Gaps

- `viewer-shows-session` The browser viewer shows a session's events from its stream URL. This skill has no browser driver.
- `wrangler-binding` `local run` passes the receiver's URL to `wrangler dev` as `--var SENTRY_SPOTLIGHT`. The offline drive has no Wrangler project or binary.
