# How Sentry reads OTel data

This applies to every OTLP path: native OTel, a Sentry SDK's OTLP
integration, and a Collector. Sentry reads standard OTel semantic
conventions. It needs no Sentry-specific attributes, but it honors a few.

## Look names up

Do not write an attribute name from memory. Look it up, and use the current
name:

- OTel registry, by namespace:
  `https://opentelemetry.io/docs/specs/semconv/registry/attributes/<namespace>/`,
  for example `.../attributes/http/`.
- Sentry's registry, which covers OTel names and Sentry's own, and marks
  each retired name with its replacement:

  ```bash
  curl -s https://conventions.sentry.dev/llms-full.txt | grep -A10 '^### db.system$'
  # ...
  # - Deprecated: yes (use db.system.name)
  ```

  Browse it at <https://conventions.sentry.dev/attributes/>. Known span ops
  are at <https://conventions.sentry.dev/ops/>.

Instrumentation libraries emit the names of the semconv release they were
built against, which can trail the latest spec. Match their names in manual
spans in the same service rather than mixing releases.

## Where attributes land

| OTel data                    | In Sentry                                                    |
| ---------------------------- | ------------------------------------------------------------ |
| Span and log attributes      | Same name                                                    |
| Resource attributes          | Prefixed `resource.`, so `service.name` is `resource.service.name` |
| Instrumentation scope        | `instrumentation.name`, `instrumentation.version`, and scope attributes under `instrumentation.` |
| `deployment.environment.name` (resource) | The Sentry environment. The retired `deployment.environment` works too. |
| `sentry.environment` (span or log) | The Sentry environment                                         |
| `sentry.release` (span attribute on the root span) | The release. As a resource attribute it is ignored. |
| `service.version`            | Stored as `resource.service.version`. Not mapped to a release. |
| `telemetry.sdk.language`     | The platform shown in Sentry                                 |

## Transactions, ops, and descriptions

- **Transactions.** A span is a transaction (a segment) when it has no parent
  or its parent is remote. Its name becomes the transaction name, so keep
  server span names low-cardinality, such as `GET /users/:id`, never a raw
  URL with IDs. HTTP server instrumentation names a span after the route
  only when it knows `http.route`; without the framework's instrumentation
  (Express, Django, Spring MVC, and so on) every request is named `GET` or
  `POST` and lands in one transaction.
- **Span name.** Kept as sent. An empty name falls back to `db`,
  `http.server`, or `http.client` from the attributes.
- **Op.** Sentry sets `sentry.op` from the first attribute that matches, unless
  the span already carries `sentry.op`:

  | Attribute present        | `sentry.op`                                        |
  | ------------------------ | -------------------------------------------------- |
  | `http.request.method`    | `http.server` or `http.client`, from the span kind |
  | `db.system.name`         | `db`                                               |
  | `gen_ai.operation.name`  | `gen_ai.<operation>`                               |
  | `rpc.service`            | `rpc`                                              |
  | `messaging.system`       | `message`                                          |
  | `faas.trigger`           | The trigger value                                  |
  | none of these            | `default`                                          |

- **Description.** Built from the attributes, such as
  `{http.request.method} {url.full}` for HTTP clients,
  `{http.request.method} {http.route}` for servers, and `{db.query.text}` for
  databases. Set `sentry.description` to override it. The templates are at
  <https://conventions.sentry.dev/names/>.
- **Status.** Unset and Ok are `ok`, Error is `error`. The status message is
  kept. Leave status unset on success; instrumentation should not set Ok.
- **Sample rate.** Read from a `sentry.client_sample_rate` attribute, else
  from the W3C tracestate `ot=th:` value, else 1.0. See
  [signals.md](signals.md#sampling).
- **Kind.** Stored as `sentry.kind` (`server`, `client`, `producer`,
  `consumer`, `internal`). It decides `http.server` versus `http.client`.

## GenAI spans

Sentry's AI agent views read the OTel GenAI attributes: `gen_ai.operation.name`
sets the op, and `gen_ai.conversation.id` groups spans into conversations.
Instrumentation that uses its own schema, such as OpenInference's `llm.*`
names, has no entries in Sentry's registry and does not show up there. Prompts
and outputs in `gen_ai.input.messages` and `gen_ai.output.messages` are
sensitive; record them only when the user wants them.

## Retired names

Sentry rewrites common retired names to the current ones at ingestion, so old
instrumentation still gets ops and descriptions. Write the current names in
new code anyway: other backends, and Sentry's search on the current name, rely
on them.

| Retired                           | Current                          |
| --------------------------------- | -------------------------------- |
| `http.method`                     | `http.request.method`            |
| `http.status_code`                | `http.response.status_code`      |
| `http.url`                        | `url.full`                       |
| `http.scheme`                     | `url.scheme`                     |
| `http.user_agent`                 | `user_agent.original`            |
| `http.flavor`                     | `network.protocol.version`       |
| `net.peer.name`, `net.peer.port`  | `server.address`, `server.port`  |
| `db.system`                       | `db.system.name`                 |
| `db.statement`                    | `db.query.text`                  |
| `db.operation`                    | `db.operation.name`              |
| `db.name`                         | `db.namespace`                   |
| `rpc.system`                      | `rpc.system.name`                |
| `gen_ai.system`                   | `gen_ai.provider.name`           |
| `gen_ai.usage.prompt_tokens`      | `gen_ai.usage.input_tokens`      |
| `gen_ai.usage.completion_tokens`  | `gen_ai.usage.output_tokens`     |
| `code.filepath`, `code.lineno`    | `code.file.path`, `code.line.number` |

This is the common subset. Look up anything else.

## What Sentry keeps

- String, boolean, integer, and double values are kept as is.
- Arrays are kept and shown, but cannot be searched, filtered, or
  aggregated. Nested arrays and maps inside them are dropped. A map value is
  stored as a JSON string. Use scalar attributes for anything to query.
- Span events are dropped.
- Span links are kept and shown in the trace view, but cannot be searched.
- Byte values that are not UTF-8 are dropped.

## Sources

- Trace ingestion and limits: <https://docs.sentry.io/concepts/otlp/direct/traces/>
- Log ingestion: <https://docs.sentry.io/concepts/otlp/direct/logs/>
- Sentry's registry: <https://github.com/getsentry/sentry-conventions>
