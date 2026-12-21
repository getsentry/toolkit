# PHP

## Native OTel

Zero-code instrumentation needs the `opentelemetry` PHP extension plus an
auto-instrumentation package per framework or library:

```bash
pecl install opentelemetry   # then enable extension=opentelemetry in php.ini
composer require open-telemetry/sdk open-telemetry/exporter-otlp \
  php-http/guzzle7-adapter \
  open-telemetry/opentelemetry-auto-laravel   # or -auto-symfony, -auto-slim, ...
```

```bash
export OTEL_PHP_AUTOLOAD_ENABLED="true"
# plus the environment variables from SKILL.md
```

- The OTLP exporter sends over HTTP and needs a PSR-18 HTTP client, such as
  the Guzzle adapter above.
- `OTEL_PHP_AUTOLOAD_ENABLED` makes the SDK configure itself from the
  environment when Composer's autoloader loads.
- PHP-FPM exports at the end of each request. Long-running workers such as
  queue consumers and RoadRunner need the provider flushed or shut down
  explicitly.
- For logs, the Monolog handler in `open-telemetry/opentelemetry-logger-monolog`
  exports records with trace context.

## With a Sentry SDK

Requires sentry/sentry 4.23.0+ and PHP 8.1+:

```bash
composer require open-telemetry/sdk open-telemetry/exporter-otlp
```

```php
\Sentry\init([
    'dsn' => '<dsn>',
    'integrations' => [
        new \Sentry\Integration\OTLPIntegration(),
    ],
]);
```

- If `traces_sample_rate`, `traces_sampler`, or `enable_tracing` is set, the
  integration does not register. OTLP tracing and Sentry tracing cannot run
  together.
- `setupOtlpTracesExporter: false` keeps a TracerProvider you configure
  yourself. `collectorUrl` sends spans to your Collector instead.
- Laravel and Symfony have their own guides.

Docs: <https://docs.sentry.io/platforms/php/integrations/otlp/>
