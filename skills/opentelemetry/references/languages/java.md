# Java

## Native OTel

The OpenTelemetry Java agent instruments common libraries with no code
change. Download `opentelemetry-javaagent.jar` from the
opentelemetry-java-instrumentation releases on GitHub, set the environment
variables from SKILL.md, and run:

```bash
java -javaagent:path/to/opentelemetry-javaagent.jar -jar app.jar
```

- The agent defaults to `http/protobuf`, and exports traces, metrics, and
  logs. Keep `OTEL_METRICS_EXPORTER=none`.
- It captures logs from Logback, Log4j, and `java.util.logging` with trace
  context, with no appender to configure.
- Without the agent, `opentelemetry-sdk-extension-autoconfigure` reads the
  same variables, or system properties such as `otel.exporter.otlp.protocol`.
  It defaults to `grpc`, so set `http/protobuf`.
- Spring Boot apps can use the OpenTelemetry Spring Boot starter instead of
  the agent, with the same `otel.*` properties in `application.properties`.

## With a Sentry SDK

Sentry has three Java setups. For OTel-owned spans exported over OTLP, use
`io.sentry:sentry-opentelemetry-otlp`, or `sentry-opentelemetry-otlp-spring`
for Spring Boot. It brings the OTel SDK autoconfiguration and OTLP exporter:

```java
import io.opentelemetry.sdk.autoconfigure.AutoConfiguredOpenTelemetrySdk;
import io.sentry.Sentry;
import io.sentry.opentelemetry.otlp.OpenTelemetryOtlpEventProcessor;

AutoConfiguredOpenTelemetrySdk.builder()
    .setResultAsGlobal()
    .addPropertiesSupplier(() -> {
        Map<String, String> p = new HashMap<>();
        p.put("otel.traces.exporter", "otlp");
        p.put("otel.exporter.otlp.traces.endpoint", "<base>/v1/traces");
        p.put("otel.exporter.otlp.traces.protocol", "http/protobuf");
        p.put("otel.exporter.otlp.traces.headers", "x-sentry-auth=sentry sentry_key=<public-key>");
        p.put("otel.propagators", "tracecontext,baggage,sentry");
        p.put("otel.logs.exporter", "none");
        p.put("otel.metrics.exporter", "none");
        return p;
    })
    .build();

Sentry.init(options -> {
    options.setDsn("<dsn>");
    // Links Sentry events to the active OTel span.
    options.addEventProcessor(new OpenTelemetryOtlpEventProcessor());
});
```

The other two setups do not export OTLP. `sentry-opentelemetry-agent`
(`-javaagent`, Sentry's recommended path for broad coverage) and the
agentless modules turn OTel spans into Sentry spans and sample with Sentry's
`traces-sample-rate`. Pick one setup per service.

- A BOM that manages OTel versions, such as Spring Boot's, can override
  Sentry's OTel dependencies and mix versions. Import
  `io.sentry:sentry-opentelemetry-bom` before it.
- `sentry-opentelemetry-agent` and the Sentry SDK must be the same version.
  Init throws when they differ.
- When running Sentry's agent, set `OTEL_TRACES_EXPORTER`,
  `OTEL_METRICS_EXPORTER`, and `OTEL_LOGS_EXPORTER` to `none` unless OTel
  should also export elsewhere.

Docs: <https://docs.sentry.io/platforms/java/opentelemetry/setup/otlp/>,
<https://docs.sentry.io/platforms/java/opentelemetry/setup/>
