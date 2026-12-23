# Python

## Native OTel

Zero-code, driven by the environment variables in SKILL.md:

```bash
pip install opentelemetry-distro opentelemetry-exporter-otlp-proto-http
opentelemetry-bootstrap -a install   # adds instrumentations for installed libraries
export OTEL_EXPORTER_OTLP_PROTOCOL="http/protobuf"
export OTEL_PYTHON_LOGGING_AUTO_INSTRUMENTATION_ENABLED="true"
opentelemetry-instrument python app.py
```

- `opentelemetry-distro` defaults the protocol to `grpc`, and Sentry only
  takes HTTP. Without `http/protobuf`, the exporter fails or looks for the
  gRPC package.
- The distro also turns on the metrics exporter. Keep
  `OTEL_METRICS_EXPORTER=none`.
- `OTEL_PYTHON_LOGGING_AUTO_INSTRUMENTATION_ENABLED` bridges the standard
  `logging` module, so log records export with trace context.
- Instrumentation package versions (`0.Nb0`) must match the SDK's release
  (`1.N`). `opentelemetry-bootstrap` picks matching ones.

## With a Sentry SDK

The Python SDK does not turn OTel API spans into Sentry spans. If a library
emits spans through `opentelemetry-api`, such as an AI agent framework, use
this setup; with only Sentry tracing, those spans go to OTel's no-op provider
and are lost.

`OTLPIntegration` sets up an exporter from the DSN and ties Sentry errors and
logs to the active OTel span:

```bash
pip install "sentry-sdk[opentelemetry-otlp]"
```

```python
import sentry_sdk
from sentry_sdk.integrations.otlp import OTLPIntegration

sentry_sdk.init(
    dsn="<dsn>",
    # No traces_sample_rate or traces_sampler: OpenTelemetry owns tracing.
    integrations=[OTLPIntegration()],
)
```

Configure OTel instrumentation as usual. Options on `OTLPIntegration()`:

- `setup_otlp_traces_exporter` (default `True`): set `False` to keep a
  TracerProvider you configure yourself.
- `collector_url`: send spans to your Collector instead of Sentry.
- `setup_propagator` (default `False`): replaces the global propagator with
  Sentry's. To send both W3C and Sentry headers, set `CompositePropagator([TraceContextTextMapPropagator(), SentryOTLPPropagator()])`
  yourself.
- `capture_exceptions` (default `False`): also sends exceptions recorded with
  `span.record_exception` to Sentry as errors.

Do not also point an OTel exporter at Sentry, or each span arrives twice.

Docs: <https://docs.sentry.io/platforms/python/integrations/otlp/>
