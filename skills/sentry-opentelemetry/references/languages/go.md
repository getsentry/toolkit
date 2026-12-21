# Go

Go has no zero-code agent for most apps. Instrument with the contrib
libraries, such as `go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp`.

## Native OTel

```bash
go get go.opentelemetry.io/otel \
       go.opentelemetry.io/otel/sdk \
       go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp
```

```go
import (
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
)

// Reads the OTEL_EXPORTER_OTLP_* variables from SKILL.md.
exporter, err := otlptracehttp.New(ctx)
if err != nil {
	return err
}
// The default resource reads OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES.
tp := sdktrace.NewTracerProvider(sdktrace.WithBatcher(exporter))
defer tp.Shutdown(ctx) // flushes the batch
otel.SetTracerProvider(tp)
otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator(
	propagation.TraceContext{}, propagation.Baggage{},
))
```

- Use the `otlptracehttp` exporter. `otlptracegrpc` cannot reach Sentry.
- Go sets no propagator by default. Without `SetTextMapPropagator`, traces
  stop at service boundaries.
- Pass `ctx` through every call. A span started from
  `context.Background()` starts a new trace.
- Logs: `go.opentelemetry.io/otel/sdk/log` with the
  `otlplog/otlploghttp` exporter, and a bridge such as
  `go.opentelemetry.io/contrib/bridges/otelslog` for `log/slog`. Log with the
  request's context so records carry the trace ID.

## With a Sentry SDK

Requires sentry-go v0.45.0+, Go 1.25+, and `go.opentelemetry.io/otel`
v1.43.0+:

```bash
go get github.com/getsentry/sentry-go \
       github.com/getsentry/sentry-go/otel \
       github.com/getsentry/sentry-go/otel/otlp
```

```go
import (
	"github.com/getsentry/sentry-go"
	sentryotel "github.com/getsentry/sentry-go/otel"
	sentryotlp "github.com/getsentry/sentry-go/otel/otlp"
)

sentry.Init(sentry.ClientOptions{
	Dsn: "<dsn>",
	Integrations: func(i []sentry.Integration) []sentry.Integration {
		return append(i, sentryotel.NewOtelIntegration())
	},
})

exporter, err := sentryotlp.NewTraceExporter(ctx, "<dsn>")
if err != nil {
	return err
}
tp := sdktrace.NewTracerProvider(sdktrace.WithBatcher(exporter))
otel.SetTracerProvider(tp)
```

- Errors link to the trace only when captured with the context:
  `hub.Client().CaptureException(err, &sentry.EventHint{Context: ctx}, hub.Scope())`.
  Plain `sentry.CaptureException(err)` is not linked.
- The integration sets no propagator. Set the W3C one as above.
- `sentryotel.NewSentrySpanProcessor` and `NewSentryPropagator` were removed
  in v0.47.0. Replace them with this setup.
- Behind a Collector, drop `sentryotlp` and keep `NewOtelIntegration()`.

Docs: <https://docs.sentry.io/platforms/go/tracing/instrumentation/opentelemetry/>
