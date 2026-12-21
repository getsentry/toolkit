# Traces, logs, and metrics

Sentry ingests OTLP traces and logs. OTLP metrics are not generally
available. Pick the signal by what the user will ask of the data.

| Record it as     | When                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------- |
| A span           | A unit of work with a duration that someone will look for in a trace                   |
| A span attribute | A fact about that work to filter or group by: route, customer tier, cache hit, retries |
| A log            | Something that happened at a point in time: a decision, a warning, an exception       |
| A metric         | A count or distribution across many requests, read as a graph rather than one by one   |

## Spans

Make a span for work that someone would look for and that has a meaningful
duration:

| Make a span                                    | Do not                                               |
| ---------------------------------------------- | ---------------------------------------------------- |
| Request handlers, jobs, queue consumers        | Helpers, getters, and loop iterations                |
| Calls out: HTTP, database, cache, queue, LLM   | Work that auto-instrumentation already covers        |
| A distinct business step: charge, render, sync | Steps too fast or too many to read in a trace view   |

- Check what the instrumentation libraries already produce before you add
  manual spans, so nothing is recorded twice.
- Name spans for the operation, with low cardinality: `charge card`,
  `GET /orders/:id`. Put IDs in attributes, never in the name.
- Set span kind: `SERVER` for incoming requests, `CLIENT` for outgoing calls,
  `PRODUCER` and `CONSUMER` for queues. Sentry derives the op from it.
- Record a failure by setting status Error with a short message. On a server
  span, a 4xx response is not an error: the client made the mistake.
- Do not use span events, including `recordException`/`record_exception`.
  Sentry drops them. Put the data in attributes, or emit a log while the span
  is active.
- End spans on every path, and flush and shut down the provider before the
  process exits. In serverless functions, flush before returning, or the
  batch is lost.

## Logs

- Send logs through the OTel logs SDK and its bridge for the language's
  logging library, so existing log calls are exported. The language files
  name the bridges.
- Emit logs while a span is active. The log then carries the trace and span
  IDs, and Sentry shows it in that trace. A log without a trace ID gets a
  random one, so it stands alone.
- Severity number maps to the Sentry level: 1-4 `trace`, 5-8 `debug`, 9-12
  `info`, 13-16 `warn`, 17-20 `error`, 21-24 `fatal`. Without a number, Sentry
  parses the severity text, defaulting to `info`.
- Keep the body a readable message, and put the variable parts in
  attributes, so the logs can be searched and grouped. A structured body is
  stored as a JSON string.
- For an exception, log at error level with `exception.type`,
  `exception.message`, and `exception.stacktrace` attributes.

## Errors

OTLP spans and logs show failures in traces and logs. A Sentry SDK in the
service adds Sentry error events: issues grouped by stack trace, with
alerting and ownership. To get those, use the Sentry SDK + OTel setup from
the language file and capture exceptions with the Sentry SDK.

## Metrics

OTLP metrics are not generally available. Set `OTEL_METRICS_EXPORTER=none`
(or remove the metrics exporter) so the SDK stops sending them to Sentry.

- With a Sentry SDK, use its metrics API instead. Sentry links those metrics
  to the active trace.
- When a metric is really a property of one request, such as payload size,
  record it as a span attribute and aggregate it in Sentry.
- Only if the project's OTLP settings show a metrics endpoint: Sentry keeps
  gauges, delta monotonic sums (counters), cumulative non-monotonic sums
  (as gauges), and delta histograms. It drops cumulative counters and
  histograms, delta up-down counters, and summaries. Configure the exporter
  for delta temporality:
  `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=delta`.
- Keep metric attributes low-cardinality: route, status class, region. User
  and request IDs belong on spans or logs.

## Sources

- Traces: <https://docs.sentry.io/concepts/otlp/direct/traces/>
- Logs: <https://docs.sentry.io/concepts/otlp/direct/logs/>
