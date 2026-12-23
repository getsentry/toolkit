# Rust

The `opentelemetry` crates are pre-1.0, and their APIs change between minor
versions. Every `opentelemetry*` crate in the project, and the crates built
on them, must target the same minor version. Check each crate's dependencies
on crates.io before you add it.

## Native OTel

```toml
[dependencies]
opentelemetry = "<minor>"
opentelemetry_sdk = "<minor>"
opentelemetry-otlp = "<minor>" # default features: HTTP/protobuf over blocking reqwest
```

```rust
use opentelemetry::global;
use opentelemetry::propagation::TextMapCompositePropagator;
use opentelemetry_sdk::propagation::{BaggagePropagator, TraceContextPropagator};
use opentelemetry_sdk::trace::SdkTracerProvider;

// Reads the OTEL_EXPORTER_OTLP_* variables from SKILL.md.
let exporter = opentelemetry_otlp::SpanExporter::builder()
    .with_http()
    .build()?;
// The default resource reads OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES.
let provider = SdkTracerProvider::builder()
    .with_batch_exporter(exporter)
    .build();
global::set_tracer_provider(provider.clone());
global::set_text_map_propagator(TextMapCompositePropagator::new(vec![
    Box::new(TraceContextPropagator::new()),
    Box::new(BaggagePropagator::new()),
]));

// Before exit, flush the batch:
provider.shutdown()?;
```

- Use `with_http()`. `with_tonic()` is gRPC and cannot reach Sentry.
- No propagator is set by default. Without one, traces stop at service
  boundaries.
- Apps built on the `tracing` crate keep their spans and add
  `tracing-opentelemetry`:
  `tracing_opentelemetry::layer().with_tracer(provider.tracer("checkout"))`
  in a `tracing_subscriber::registry()`.
- Logs: `opentelemetry_otlp::LogExporter` with `SdkLoggerProvider`, and
  `opentelemetry-appender-tracing`'s `OpenTelemetryTracingBridge` as a
  `tracing` layer. Events inside a span carry its trace ID.
- Turn off the `metrics` feature, or keep `OTEL_METRICS_EXPORTER=none`.

## With a Sentry SDK

The Rust SDK has no OTLP integration. Its OpenTelemetry integration turns
OTel spans into Sentry spans, so Sentry tracing stays on and samples them:

```toml
[dependencies]
sentry = { version = "<version>", features = ["opentelemetry"] }
opentelemetry = { version = "<minor sentry-opentelemetry uses>", features = ["trace"] }
opentelemetry_sdk = { version = "<same>", features = ["trace"] }
```

```rust
use opentelemetry::global;
use opentelemetry_sdk::trace::SdkTracerProvider;
use sentry::integrations::opentelemetry as sentry_opentelemetry;

let _guard = sentry::init(
    sentry::ClientOptions::new()
        .dsn("<dsn>")
        .traces_sample_rate(1.0),
);
global::set_text_map_propagator(sentry_opentelemetry::SentryPropagator::new());
let provider = SdkTracerProvider::builder()
    .with_span_processor(sentry_opentelemetry::SentrySpanProcessor::new())
    .build();
global::set_tracer_provider(provider);
```

- `sentry-opentelemetry` often trails the latest `opentelemetry` release.
  Pin the app's `opentelemetry` crates to the minor it depends on, or the
  app ends up with two copies and Sentry sees no spans.
- Create spans only through the OTel API. Mixing in Sentry's span API
  nests spans wrongly.
- `SentryPropagator` reads and writes only `sentry-trace`. To also join
  W3C-traced OTel services, combine it with `TraceContextPropagator` in a
  `TextMapCompositePropagator`.
- For OTLP export alongside the Sentry SDK, use the native setup above and
  capture errors with the Sentry SDK. They are not linked to the OTel spans.

Docs: <https://docs.sentry.io/platforms/rust/tracing/instrumentation/automatic-instrumentation/>
