# Forward OTel data to Sentry through a Collector

Use a pipeline when telemetry comes from infrastructure, needs processing
before Sentry, or goes to several destinations. The OpenTelemetry Collector,
Vector, and Fluent Bit all work. Application code does not change.

## One project: the `otlphttp` exporter

Take the endpoint and public key from the project's
**Settings > Client Keys (DSN) > OpenTelemetry (OTLP)**. The base `endpoint`
covers traces and logs, because the exporter appends `/v1/traces` and
`/v1/logs`:

```yaml
exporters:
  otlphttp/sentry:
    endpoint: https://o<orgId>.ingest.sentry.io/api/<projectId>/integration/otlp
    headers:
      x-sentry-auth: "sentry sentry_key=<public-key>"
    compression: gzip
    encoding: proto
```

To send only one signal, use `traces_endpoint` or `logs_endpoint` with the
full `/v1/traces` or `/v1/logs` path instead of `endpoint`.

The Collector is also the bridge for sources that only speak OTLP/gRPC:
receive on the `otlp` receiver's `grpc` protocol (port 4317) and export with
`otlphttp`. Do not add a `metrics` pipeline that exports to Sentry; OTLP
metrics are not generally available.

## Several projects: the `sentry` exporter

OTLP endpoints belong to one project. To route each service to its own
project from one Collector, use the `sentry` exporter. It ships in
`otelcol-contrib`, so there is nothing to build.

It authenticates with an Internal Integration token, not a DSN key. The
token needs **Organization: Read** and **Project: Read**, plus
**Project: Write** for `auto_create_projects`.

```yaml
exporters:
  sentry:
    url: https://sentry.io
    org_slug: ${env:SENTRY_ORG_SLUG}
    auth_token: ${env:SENTRY_AUTH_TOKEN}

service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [batch]
      exporters: [sentry]
    logs:
      receivers: [otlp]
      processors: [batch]
      exporters: [sentry]
```

By default it sends each service to the project whose slug equals its
`service.name` resource attribute. Options:

| Option                                 | Default        | Use                                                          |
| -------------------------------------- | -------------- | ------------------------------------------------------------ |
| `auto_create_projects`                 | `false`        | Create missing projects. The org needs at least one team.    |
| `routing.project_from_attribute`       | `service.name` | Route on a different resource attribute.                     |
| `routing.attribute_to_project_mapping` | none           | Map attribute values to project slugs that differ from them. |

Prefer `otlphttp` when every service shares one project. The alternative for
several projects with `otlphttp` is one exporter per project behind the
Collector's routing connector, which is more config to keep in sync.

## Docs

- Collector: <https://docs.sentry.io/concepts/otlp/forwarding/pipelines/collector/>
- Sentry exporter: <https://docs.sentry.io/concepts/otlp/forwarding/pipelines/sentry-exporter/>
- Source guides (CloudWatch, Kafka, Nginx, syslog, Windows events): <https://docs.sentry.io/concepts/otlp/forwarding/sources/>
