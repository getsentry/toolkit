# .NET

## Native OTel

```bash
dotnet add package OpenTelemetry.Extensions.Hosting
dotnet add package OpenTelemetry.Exporter.OpenTelemetryProtocol
dotnet add package OpenTelemetry.Instrumentation.AspNetCore
dotnet add package OpenTelemetry.Instrumentation.Http
```

```csharp
builder.Services.AddOpenTelemetry()
    .ConfigureResource(r => r.AddService("checkout"))
    .WithTracing(t => t
        .AddSource("Checkout") // your own ActivitySource names
        .AddAspNetCoreInstrumentation()
        .AddHttpClientInstrumentation())
    .WithLogging() // exports ILogger records with trace context
    .UseOtlpExporter();
```

`UseOtlpExporter()` reads the environment variables from SKILL.md and covers
every signal configured above.

- The .NET exporter defaults to `grpc`. Set
  `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`.
- With `http/protobuf`, a base `OTEL_EXPORTER_OTLP_ENDPOINT` gets
  `/v1/traces` and `/v1/logs` appended. An `Endpoint` set in code on
  `AddOtlpExporter(o => ...)` is used as given, so it needs the full
  `/v1/traces` URL.
- Spans are `Activity` objects. Only `ActivitySource` names passed to
  `AddSource` are exported.
- Leave out `.WithMetrics(...)`, or keep `OTEL_METRICS_EXPORTER=none`.

## With a Sentry SDK

`Sentry.OpenTelemetry.Exporter` adds an OTLP exporter configured from the
DSN, and `UseOtlp()` stops Sentry from creating its own spans:

```bash
dotnet add package Sentry.OpenTelemetry.Exporter
```

```csharp
using var tracerProvider = Sdk.CreateTracerProviderBuilder()
    .AddSource("Checkout")
    .AddHttpClientInstrumentation()
    .AddSentryOtlpExporter("<dsn>")
    .Build();

SentrySdk.Init(options =>
{
    options.Dsn = "<dsn>";
    options.UseOtlp();
});
```

- `TracesSampleRate` and `TracesSampler` have no effect after `UseOtlp()`.
  Sample on the TracerProvider, for example
  `.SetSampler(new ParentBasedSampler(new TraceIdRatioBasedSampler(0.25)))`.
- Since 7.0.0 the exporter no longer sets `SentryPropagator`. Propagation is
  OTel's default W3C. To also exchange `sentry-trace` headers with services
  on Sentry tracing, set
  `new CompositeTextMapPropagator([new TraceContextPropagator(), new SentryPropagator()])`
  with `Sdk.SetDefaultTextMapPropagator`.
- `Sentry.OpenTelemetry`, the older span processor package, is deprecated.
  Replace it with `Sentry.OpenTelemetry.Exporter`.
- Requires Sentry 6.5.0+ and OpenTelemetry 1.12.0+.

Docs: <https://docs.sentry.io/platforms/dotnet/tracing/instrumentation/opentelemetry-otlp/>
