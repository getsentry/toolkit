---
name: sentry-opentelemetry
description: Send OpenTelemetry (OTel) traces and logs to Sentry over OTLP, and connect OTel-instrumented services with Sentry SDKs. Use when the user sets up an OTel SDK or OpenTelemetry Collector for Sentry, asks for Sentry's OTLP endpoint or auth header, routes OTel data to several Sentry projects, mixes a Sentry SDK with OTel instrumentation, or asks why OTel spans, span events, or attributes look wrong in Sentry.
---

# Sentry and OpenTelemetry

Sentry ingests OpenTelemetry traces and logs over OTLP/HTTP. It does not
ingest OTLP metrics.

## Pick the setup

| The user has                                                         | Use                                                                                         |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| An app instrumented with an OTel SDK, and no Sentry SDK              | Direct export from the OTel SDK (below)                                                     |
| Infrastructure sources, transforms, or several destinations          | An OpenTelemetry Collector, Vector, or Fluent Bit ([collector.md](references/collector.md)) |
| Many services that should land in different Sentry projects          | The `sentry` exporter in the Collector ([collector.md](references/collector.md))            |
| A Sentry SDK and OTel instrumentation, in one service or across them | [sentry-sdk.md](references/sentry-sdk.md)                                                   |
| A managed platform such as Vercel, Cloudflare, or Heroku             | That platform's log and trace drain: <https://docs.sentry.io/product/drains/>               |

## Endpoints and auth

OTLP endpoints belong to one Sentry project. Copy them from the project's
**Settings > Client Keys (DSN) > OpenTelemetry (OTLP)**. They look like this:

```text
https://o<orgId>.ingest.sentry.io/api/<projectId>/integration/otlp/v1/traces
https://o<orgId>.ingest.sentry.io/api/<projectId>/integration/otlp/v1/logs
https://o<orgId>.ingest.sentry.io/api/<projectId>/integration/otlp
```

The last one is the combined base endpoint. An exporter that appends
`/v1/traces` and `/v1/logs` itself, such as the Collector's `otlphttp`
`endpoint`, takes the base. Signal-specific settings take the full path.

Every request carries the project's public key, which is the key part of its
DSN, in this header:

```text
x-sentry-auth: sentry sentry_key=<public-key>
```

## Direct export from an OTel SDK

Most OTel SDKs read the standard environment variables:

```bash
export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT="https://o<orgId>.ingest.sentry.io/api/<projectId>/integration/otlp/v1/traces"
export OTEL_EXPORTER_OTLP_TRACES_HEADERS="x-sentry-auth=sentry sentry_key=<public-key>"
export OTEL_EXPORTER_OTLP_LOGS_ENDPOINT="https://o<orgId>.ingest.sentry.io/api/<projectId>/integration/otlp/v1/logs"
export OTEL_EXPORTER_OTLP_LOGS_HEADERS="x-sentry-auth=sentry sentry_key=<public-key>"
```

Or configure the exporter in code. With the Node SDK:

```typescript
import { NodeSDK } from "@opentelemetry/sdk-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";

const sdk = new NodeSDK({
  traceExporter: new OTLPTraceExporter({
    url: "https://o<orgId>.ingest.sentry.io/api/<projectId>/integration/otlp/v1/traces",
    headers: { "x-sentry-auth": "sentry sentry_key=<public-key>" },
  }),
});

sdk.start();
```

The endpoints take OTLP over HTTP. If a service can only export OTLP over
gRPC, send it to a Collector and export to Sentry with `otlphttp`.

## What Sentry keeps

Check these before you debug missing data:

- Span events are dropped at ingestion. Record what matters as span
  attributes, or as logs, instead.
- Span links are stored and shown in the trace view, but cannot be searched,
  filtered, or aggregated.
- Array attributes, on spans and logs, are stored and shown, but cannot be
  searched, filtered, or aggregated. Use scalar attributes for anything the
  user wants to query.
- OTLP metrics are not ingested.

## More

- OTLP overview: <https://docs.sentry.io/concepts/otlp/>
- Direct export: <https://docs.sentry.io/concepts/otlp/direct/>
- Forwarding: <https://docs.sentry.io/concepts/otlp/forwarding/>
