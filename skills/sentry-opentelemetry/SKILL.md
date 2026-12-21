---
name: sentry-opentelemetry
description: Send OpenTelemetry (OTel) traces and logs to Sentry, with or without a Sentry SDK. Use when the user instruments a service with OTel for Sentry, exports OTLP to Sentry from an OTel SDK or Collector, runs a Sentry SDK next to OTel, links a Sentry frontend to an OTel backend, picks OTel attribute names that Sentry understands, or asks why OTel spans, logs, attributes, or metrics are missing or look wrong in Sentry.
---

# Sentry and OpenTelemetry

Sentry ingests OTel traces and logs over OTLP/HTTP. OTLP metrics are not
generally available. Both setups share the same semantics:

- **Native OTel**: an OTel SDK exports OTLP to Sentry, directly or through a
  Collector. No Sentry SDK.
- **Sentry SDK + OTel**: OTel owns spans. The Sentry SDK adds error events
  and ties them, and Sentry logs, to the active OTel span. Spans go over OTLP
  and Sentry tracing stays off, except in Rust.

## Pick the setup

| The user has                                                     | Read                                                                            |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| A service to instrument, in a known language                     | The language file below. Each covers both ways.                                 |
| Infrastructure sources, transforms, gRPC-only exporters, fan-out | [collector.md](references/collector.md)                                         |
| Many services that should land in different Sentry projects      | [collector.md](references/collector.md), the `sentry` exporter                  |
| A Sentry SDK frontend or mobile app calling an OTel backend      | [Frontend to OTel backend](#frontend-to-otel-backend) below                     |
| Sentry tracing, with libraries that emit spans through the OTel API | The language file. Node, Java, and Rust capture them as Sentry spans; other SDKs need the OTLP setup |
| A managed platform such as Vercel, Cloudflare, or Heroku         | That platform's drain: <https://docs.sentry.io/product/drains/>                 |
| Questions about attribute names, span ops, or transaction names  | [semantics.md](references/semantics.md)                                         |
| A choice between a span, an attribute, a log, or a metric        | [signals.md](references/signals.md)                                             |

Languages: [Node.js](references/languages/node.md),
[Python](references/languages/python.md), [Java](references/languages/java.md),
[.NET](references/languages/dotnet.md), [Go](references/languages/go.md),
[Ruby](references/languages/ruby.md), [PHP](references/languages/php.md),
[Rust](references/languages/rust.md). For another language, use its OTel SDK
with the environment variables below.

## Endpoints and auth

Each Sentry project has its own OTLP endpoints and public key, under
**Project Settings > Client Keys (DSN) > OpenTelemetry (OTLP)**:

```text
https://o<orgId>.ingest.sentry.io/api/<projectId>/integration/otlp            # base
https://o<orgId>.ingest.sentry.io/api/<projectId>/integration/otlp/v1/traces
https://o<orgId>.ingest.sentry.io/api/<projectId>/integration/otlp/v1/logs
```

Most OTel SDKs read the standard variables. With the generic
`OTEL_EXPORTER_OTLP_ENDPOINT`, the SDK appends `/v1/traces` and `/v1/logs`
itself, so give it the base:

```bash
export OTEL_SERVICE_NAME="checkout"
export OTEL_RESOURCE_ATTRIBUTES="deployment.environment.name=production"
export OTEL_EXPORTER_OTLP_ENDPOINT="https://o<orgId>.ingest.sentry.io/api/<projectId>/integration/otlp"
export OTEL_EXPORTER_OTLP_HEADERS="x-sentry-auth=sentry sentry_key=<public-key>"
export OTEL_EXPORTER_OTLP_PROTOCOL="http/protobuf"
export OTEL_METRICS_EXPORTER="none"
```

The per-signal variables, such as `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, take
the full `/v1/traces` URL instead.

## Rules

- **OTLP over HTTP only.** Sentry has no gRPC endpoint. Set
  `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`: the Python distro, .NET, and
  Java's SDK autoconfigure default to gRPC. A gRPC-only source goes through a Collector.
- **One pipeline owns spans.** Use one TracerProvider and one exporter to
  Sentry. With a Sentry SDK in the same service, leave Sentry tracing off
  (no `traces_sample_rate`, `tracesSampleRate`, or `TracesSampleRate`), or
  spans arrive twice. Sampling then lives on the OTel side. Rust is the
  exception; see its file.
- **Name the service and environment.** Set `service.name` and
  `deployment.environment.name` as resource attributes. Sentry maps the
  environment. It does not map `service.version` to a release: set a
  `sentry.release` span attribute on root spans, from a span processor or
  a Collector `attributes` processor. As a resource attribute it is ignored.
- **Use current semantic convention names.** Models write retired names such
  as `http.method` and `db.system` even when they know the new ones. Look
  each name up as [semantics.md](references/semantics.md) describes; do not
  write one from memory.
- **No span events.** Sentry drops them at ingestion. Record the data as span
  attributes, or as a log inside the span. See
  [signals.md](references/signals.md).
- **Sample in a way Sentry can count.** OTLP spans skip Sentry's dynamic
  sampling, and Sentry scales counts only by a sample rate it can read. See
  [signals.md](references/signals.md#sampling).
- **One logs pipeline.** With a Sentry SDK, send logs through its logger
  (turn logs on in its init) or through the OTel logs exporter, not both.
- **Scrub on the way out.** OTel instrumentation records SQL text, full URLs
  with query strings, and GenAI prompts. Sentry SDK options such as
  `send_default_pii` and `before_send` do not touch OTLP data. Drop or redact
  attributes in the OTel SDK or a Collector processor; Sentry's server-side
  data scrubbing still applies after that.
- **Check packages and versions before you add them.** Query the registry
  (`npm view`, `pip index versions`, Maven Central, `go list -m -versions`,
  NuGet, RubyGems, Packagist) and match the versions already in the project.
  OTel packages from different releases often break each other.

## Frontend to OTel backend

A browser or mobile app with a Sentry SDK joins an OTel backend's trace when
its SDK sends the W3C `traceparent` header. Enable it in the SDK's init:
`propagateTraceparent` in JavaScript, Android, Flutter, and React Native,
`enablePropagateTraceparent` on Apple, `propagate_traceparent` in Native, and
`PropagateTraceparent` in .NET.

The header carries the frontend's sampling decision. A backend on the default
`parentbased_*` sampler follows it and skips a Collector's tail sampling. To
keep tail sampling, set the backend to `OTEL_TRACES_SAMPLER=always_on`.

Relay's CORS rules let a browser OTel exporter post to the OTLP endpoints
with `x-sentry-auth`, but the Sentry browser SDK also brings errors, Session
Replay, and Web Vitals, so prefer it for the frontend.

## Verify

1. Before pointing at Sentry, print spans locally, for example with
   `OTEL_TRACES_EXPORTER=console`, and check span names, parents, and
   attributes.
2. Check the endpoint and key. This should return 200:

   ```bash
   curl -i -X POST "<base>/v1/traces" \
     -H "content-type: application/json" \
     -H "x-sentry-auth: sentry sentry_key=<public-key>" \
     -d '{"resourceSpans":[]}'
   ```

   A 401 or 403 points at the key, a 404 at the URL, and a 415 at the
   content type.
3. Send real traffic and find the trace in Sentry's trace explorer. If the
   exporter got 200 but the trace is missing, check the project's inbound
   filters (health-check filtering drops spans named like `/health` or
   `/ping`), the rate limits, and that the key belongs to the project you
   are looking at.
4. Search the change for retired attribute names:

   ```bash
   grep -rnE '"(http\.(method|status_code|url|target|scheme)|db\.(system|statement|operation|name)|net\.(peer|host)\.[a-z]+)"' .
   ```

## More

- OTLP overview: <https://docs.sentry.io/concepts/otlp/>
- Sentry SDK + OTel: <https://docs.sentry.io/concepts/otlp/sentry-with-otel/>
- Direct export: <https://docs.sentry.io/concepts/otlp/direct/>
