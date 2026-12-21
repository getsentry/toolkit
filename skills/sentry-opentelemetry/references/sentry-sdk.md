# Use a Sentry SDK with OpenTelemetry

Two different problems, with two different fixes.

## A Sentry SDK calls an OTel-instrumented service

For example, a browser or mobile app with a Sentry SDK calls a backend that
exports OTel. Enable `propagateTraceparent` in the Sentry SDK's init. The SDK
then sends the W3C `traceparent` header on outgoing requests, and the OTel
backend continues the same trace.

The option is spelled per SDK, such as `propagateTraceparent` in JavaScript,
Android, Flutter, and React Native, `enablePropagateTraceparent` on Apple,
`propagate_traceparent` in Native, and `PropagateTraceparent` in .NET. Check
the SDK's options page before you write it.

Sampling: the header carries the frontend's sampling decision. A backend with
a `parentbased_*` sampler, the OTel default, follows it and skips a
Collector's tail-based sampling. To keep tail-based sampling, set the backend
to `OTEL_TRACES_SAMPLER=always_on` so every span reaches the Collector.

## A Sentry SDK and OTel run in the same service

Use the SDK's OTLP integration. It does two things: it exports the service's
OTel spans to Sentry, and it attaches Sentry errors and logs to the active
OTel span, so an error shows up on the right span in the trace view.

It does not handle propagation between services. OTel's default W3C
`traceparent` propagator already joins services into one trace, with no
Sentry setting.

Guides:

- Python: <https://docs.sentry.io/platforms/python/integrations/otlp/>
- Node.js: <https://docs.sentry.io/platforms/javascript/guides/node/configuration/integrations/opentelemetry/>
- Java: <https://docs.sentry.io/platforms/java/opentelemetry/setup/otlp/>
- .NET: <https://docs.sentry.io/platforms/dotnet/tracing/instrumentation/opentelemetry-otlp/>
- Go: <https://docs.sentry.io/platforms/go/tracing/instrumentation/opentelemetry/>
- Ruby: <https://docs.sentry.io/platforms/ruby/integrations/otlp/>
- PHP: <https://docs.sentry.io/platforms/php/integrations/otlp/>

Overview: <https://docs.sentry.io/concepts/otlp/sentry-with-otel/>
