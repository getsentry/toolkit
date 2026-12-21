# Ruby

## Native OTel

```ruby
# Gemfile
gem "opentelemetry-sdk"
gem "opentelemetry-exporter-otlp"
gem "opentelemetry-instrumentation-all"
```

```ruby
# config/initializers/opentelemetry.rb, or before the app loads
require "opentelemetry/sdk"
require "opentelemetry/exporter/otlp"
require "opentelemetry/instrumentation/all"

OpenTelemetry::SDK.configure do |c|
  c.service_name = "checkout"
  c.use_all # or c.use "OpenTelemetry::Instrumentation::Rails", ...
end
```

- `opentelemetry-exporter-otlp` speaks HTTP/protobuf and reads the
  environment variables from SKILL.md.
- Ruby's OTel logs support ships in separate gems
  (`opentelemetry-logs-sdk`, `opentelemetry-exporter-otlp-logs`). Check their
  status before relying on them. With a Sentry SDK, Sentry's logger is the
  simpler path for logs.

## With a Sentry SDK

Requires sentry-ruby 6.4.0+:

```ruby
# Gemfile
gem "sentry-ruby"
gem "sentry-opentelemetry"
gem "opentelemetry-sdk"
gem "opentelemetry-exporter-otlp"
gem "opentelemetry-instrumentation-all"
```

```ruby
OpenTelemetry::SDK.configure do |c|
  c.use_all
end

Sentry.init do |config|
  config.dsn = "<dsn>"
  config.otlp.enabled = true
  config.otlp.setup_otlp_traces_exporter = true # off by default
end
```

- Without `setup_otlp_traces_exporter = true`, the integration only links
  Sentry events to OTel spans and sends no spans.
- Do not set `traces_sample_rate` or `instrumenter`.
- `collector_url` sends spans to your Collector instead.
- `setup_propagator` is slated for removal. Configure propagators with the
  OTel API.

Docs: <https://docs.sentry.io/platforms/ruby/integrations/otlp/>
