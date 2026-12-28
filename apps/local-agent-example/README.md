# Sentry Local agent example

A small support agent for trying [`sentry local`](https://cli.sentry.dev/commands/local/)
on an AI app. One HTTP request runs an [AI SDK](https://ai-sdk.dev/) tool loop:
the model looks up an order in SQLite, then asks a carrier API for tracking.
The carrier fails for one order, so the agent retries the tool and gives up.

The model is the AI SDK's `MockLanguageModelV4` with scripted replies, so the
example needs no API key and does the same thing on every run. Everything else
is real: the AI SDK, the Sentry SDK, the database query, and the HTTP calls.

## Run it

From this directory, after `pnpm install` at the repository root:

```sh
npx sentry local run --session acme --open
```

`local run` finds the `dev` script, starts a local receiver, and points the
Sentry SDK at it. `instrument.mjs` has no DSN. Then ask the agent about an
order that ships fine, and one that does not:

```sh
curl "localhost:3000/chat?q=Where%20is%20my%20order%20%231042%3F"
curl "localhost:3000/chat?q=Where%20is%20my%20order%20%231077%3F"
```

## What to look at

- **Traces**: the second request takes almost six seconds. Its trace shows each
  model call, the `lookupOrder` tool and its `db.query` span, and three
  `trackShipment` calls that each end in a 503 from the carrier.
- **AI**: each model call with its system prompt, messages, tool calls, tool
  results, and token counts. The tool results carry the carrier's error.
- **Errors**: the `Carrier API returned 503` exception, with source context,
  in the same trace.
- **Terminal**: a coding agent can read the same session without the viewer:

  ```sh
  npx sentry issue list @local/acme
  npx sentry trace list @local/acme
  npx sentry trace view @local/<trace-id>
  ```

`PORT` and `CARRIER_PORT` change the app's ports, 3000 and 4000 by default.
`pnpm test` runs the agent once against a stand-in receiver and checks that
its telemetry still shows the three failed tool calls and the error.
